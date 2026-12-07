import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import express from 'express';
import { createSupabaseAuth } from '../../services/supabase-auth.js';
import { requireRecentMfa, hasRecentSecondFactor, lastSecondFactorAt, MFA_REAUTH_REQUIRED } from '../../services/mfa-step-up.js';
import { responseFormat } from '../../services/response-format.js';
import { MFA_STEP_UP_MAX_AGE_MS, LIMITS } from '../../functions/system-limits.mjs';

// Sensitive actions need an authenticator code entered in the last 10 minutes.
// Sign-in is checked by the real createSupabaseAuth over a synthetic Supabase endpoint.
const URL_ = 'https://abcdefghijklmnopqrst.supabase.co';
const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);
const sec = ms => Math.floor(ms / 1000);
const jwt = payload => `h.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.s`;
const users = {
  plain: { id: '11111111-1111-4111-8111-111111111111', email: 'plain@inventa.ph', app_metadata: {} },
  enrolled: { id: '22222222-2222-4222-8222-222222222222', email: 'mfa@inventa.ph', app_metadata: {},
    factors: [{ id: 'factor-1', factor_type: 'totp', status: 'verified' }] },
};
// codeAgoMs: when the authenticator code was entered (null = only the password).
const token = (name, codeAgoMs) => jwt({ sub: users[name].id, aal: codeAgoMs === null ? 'aal1' : 'aal2', session_id: null,
  amr: [{ method: 'password', timestamp: sec(NOW - 3600000) }, ...(codeAgoMs === null ? [] : [{ method: 'totp', timestamp: sec(NOW - codeAgoMs) }])] });

function makeAuth() {
  const json = (status, body) => ({ status, text: async () => JSON.stringify(body) });
  const request = async (url, init) => {
    const sent = init.headers.Authorization?.slice(7) || '';
    const sub = JSON.parse(Buffer.from(sent.split('.')[1] || '', 'base64url').toString() || '{}').sub;
    const user = Object.values(users).find(u => u.id === sub);
    return user ? json(200, user) : json(401, {});
  };
  return createSupabaseAuth({ url: URL_, publishableKey: 'sb_publishable_X', secretKey: 'sb_secret_X',
    query: async () => ({ rows: [] }), request, now: () => NOW });
}

async function withApp(run) {
  const auth = makeAuth();
  const app = express();
  app.use(express.json(), responseFormat);
  const reached = [];
  // The route's own handler checks sign-in as before; the step-up check runs first.
  const handler = async (req, res) => {
    try { await auth.verifyIdToken(String(req.headers.authorization || '').slice(7)); }
    catch (error) { return res.status(403).json({ error: 'Invalid or expired session.', code: error.code }); }
    reached.push(req.path);
    res.json({ ok: true });
  };
  app.post('/sensitive', requireRecentMfa({ verifyIdToken: t => auth.verifyIdToken(t), now: () => NOW }), handler);
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const call = authorization => fetch(`http://127.0.0.1:${server.address().port}/sensitive`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(authorization ? { Authorization: authorization } : {}) }, body: '{}' })
    .then(async response => ({ status: response.status, body: await response.json() }));
  try { await run({ call, reached }); } finally { server.close(); }
}

test('the time of the last authenticator code is read from the sign-in methods', () => {
  assert.equal(lastSecondFactorAt({ amr: [{ method: 'password', timestamp: 100 }] }), 0);
  assert.equal(lastSecondFactorAt({ amr: [{ method: 'totp', timestamp: 100 }, { method: 'totp', timestamp: 250 }] }), 250000);
  assert.equal(lastSecondFactorAt({ amr: [{ method: 'mfa/webauthn', timestamp: 7 }] }), 7000);
  assert.equal(lastSecondFactorAt({}), 0);
  assert.equal(lastSecondFactorAt({ amr: 'totp' }), 0);
});

test('a code from the last 10 minutes is enough; an older one, none or one from the future is not', () => {
  assert.equal(MFA_STEP_UP_MAX_AGE_MS, 10 * 60000);
  assert.equal(LIMITS.security.mfaReconfirmMinutes, 10);
  const claims = ago => ({ mfa_enrolled: true, amr: [{ method: 'totp', timestamp: sec(NOW - ago) }] });
  assert.equal(hasRecentSecondFactor(claims(0), { now: NOW }), true);
  assert.equal(hasRecentSecondFactor(claims(MFA_STEP_UP_MAX_AGE_MS), { now: NOW }), true);
  assert.equal(hasRecentSecondFactor(claims(MFA_STEP_UP_MAX_AGE_MS + 1000), { now: NOW }), false);
  assert.equal(hasRecentSecondFactor(claims(-30000), { now: NOW }), true, 'small clock difference');
  assert.equal(hasRecentSecondFactor(claims(-5 * 60000), { now: NOW }), false);
  assert.equal(hasRecentSecondFactor({ mfa_enrolled: true, amr: [{ method: 'password', timestamp: sec(NOW) }] }, { now: NOW }), false);
  // Accounts without two-factor sign-in have no code to ask for.
  assert.equal(hasRecentSecondFactor({ mfa_enrolled: false, amr: [] }, { now: NOW }), true);
});

test('the API asks for the code again on an old two-factor session, and lets a fresh one through', async () => {
  await withApp(async ({ call, reached }) => {
    const old = await call(`Bearer ${token('enrolled', 45 * 60000)}`);
    assert.equal(old.status, 403);
    assert.equal(old.body.code, MFA_REAUTH_REQUIRED);
    assert.equal(old.body.success, false);
    assert.match(old.body.message, /authenticator app/u);
    assert.equal(old.body.error, old.body.message, 'error is a sentence, as on other /api routes');
    assert.equal(old.body.maxAgeMinutes, 10);
    assert.deepEqual(reached, [], 'the action did not run');

    // Entering the code again gives a token with a new time.
    const fresh = await call(`Bearer ${token('enrolled', 20000)}`);
    assert.equal(fresh.status, 200);
    assert.deepEqual(reached, ['/sensitive']);
  });
});

test('other sessions get the same answer as before the check', async () => {
  await withApp(async ({ call, reached }) => {
    // No two-factor sign-in: nothing to ask for.
    assert.equal((await call(`Bearer ${token('plain', null)}`)).status, 200);
    // Password-only session of a two-factor account: still refused by the sign-in check itself.
    const pending = await call(`Bearer ${token('enrolled', null)}`);
    assert.equal(pending.status, 403);
    assert.equal(pending.body.code, 'auth/mfa-required');
    // Missing or unknown sign-in: the handler's own answer, not MFA_REAUTH_REQUIRED.
    assert.notEqual((await call(null)).body.code, MFA_REAUTH_REQUIRED);
    assert.notEqual((await call(`Bearer ${jwt({ sub: 'nobody' })}`)).body.code, MFA_REAUTH_REQUIRED);
    assert.equal(reached.length, 1);
  });
});

test('the check is on every sensitive route, before its handler, and on no other', () => {
  const read = file => readFileSync(new URL(`../../routes/${file}`, import.meta.url), 'utf8');
  const keys = read('apikeys.js');
  assert.match(keys, /router\.post\('\/generate', allowFields\([^)]*\), recentMfa, handlers\.create\)/u);
  assert.match(keys, /router\.post\('\/:id\/replace', allowFields\(\[\]\), recentMfa, handlers\.replace\)/u);
  assert.match(keys, /router\.delete\('\/:id', recentMfa, handlers\.revoke\)/u);
  assert.equal((keys.match(/, recentMfa, /gu) || []).length, 3, 'only create, replace and revoke');
  assert.match(read('checkout.js'), /'\/create-gcash'[\s\S]*requireRecentMfa\([\s\S]*handlers\.checkout\)/u);
  assert.match(read('account.js'), /'\/deletion'[\s\S]*requireRecentMfa\([\s\S]*createAccountDeletionHandler/u);
  assert.match(read('auth.js'), /router\.post\('\/mfa\/recovery-codes'[\s\S]*requireRecentMfa\([\s\S]*mfaRecovery\.generate\)/u);
  assert.doesNotMatch(read('auth.js'), /'\/mfa\/recover'[^\n]*requireRecentMfa/u, 'recovery must work without the app');
});

test('both apps send these requests through the code dialog', () => {
  const read = file => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
  for (const app of ['dashboard', 'admin-panel']) {
    assert.match(read(`${app}/src/app/layout.tsx`), /<MfaReconfirmDialog \/>/u);
    assert.match(read(`${app}/src/lib/supabase-auth.ts`), /response = await withRecentMfa\(/u);
  }
  assert.equal(read('dashboard/src/components/auth/MfaReconfirmDialog.tsx'), read('admin-panel/src/components/auth/MfaReconfirmDialog.tsx'));
  assert.match(read('dashboard/src/lib/api-keys.ts'), /withRecentMfa\(/u);
  assert.match(read('dashboard/src/app/dashboard/products/page.tsx'), /withRecentMfa\(async \(\) => fetch\(`\$\{API_URL\}\/api\/v1\/api-keys\/generate`/u);
  assert.match(read('dashboard/src/components/subscription/SubscriptionModal.tsx'), /withRecentMfa\(async \(\) => \{\s*const token = await user\.getIdToken\(\);\s*return fetch\(`\$\{API_BASE\}\/api\/v1\/checkout\/create-gcash`/u);
  assert.match(read('dashboard/src/app/dashboard/privacy/page.tsx'), /withRecentMfa\(async \(\) => fetch\(`\$\{base\}\/api\/v1\/account\/deletion`/u);
});
