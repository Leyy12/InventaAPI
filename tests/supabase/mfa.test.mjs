import test from 'node:test';
import assert from 'node:assert/strict';
import { createSupabaseAuth, tokenAssurance } from '../../services/supabase-auth.js';
import { createMfaRecoveryHandlers, hashRecoveryCode, normalizeRecoveryCode, generateRecoveryCode,
  RECOVERY_CODE_COUNT, MAX_FAILED_ATTEMPTS } from '../../services/mfa-recovery.js';

// Two-factor sign-in over a synthetic Supabase Auth endpoint; nothing leaves the process.
const URL_ = 'https://abcdefghijklmnopqrst.supabase.co';
const jwt = payload => `h.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.s`;
const verified = [{ id: 'factor-1', factor_type: 'totp', status: 'verified' }];
const users = {
  plain: { id: '11111111-1111-4111-8111-111111111111', email: 'plain@inventa.ph', app_metadata: {} },
  enrolled: { id: '22222222-2222-4222-8222-222222222222', email: 'mfa@inventa.ph', app_metadata: {}, factors: verified },
  unverified: { id: '33333333-3333-4333-8333-333333333333', email: 'half@inventa.ph', app_metadata: {},
    factors: [{ id: 'factor-x', factor_type: 'totp', status: 'unverified' }] },
  admin: { id: '44444444-4444-4444-8444-444444444444', email: 'admin@inventa.ph', app_metadata: {} },
};
const token = (name, aal = 'aal1') => jwt({ sub: users[name].id, aal, amr: [{ method: 'password', timestamp: 1 },
  ...(aal === 'aal2' ? [{ method: 'totp', timestamp: 2 }] : [])] });

function fixture() {
  const calls = [];
  const json = (status, body) => ({ status, text: async () => JSON.stringify(body) });
  const request = async (url, init) => {
    calls.push({ url, ...init });
    const path = url.slice(`${URL_}/auth/v1`.length);
    if (path === '/user') {
      const sent = init.headers.Authorization?.slice(7) || '';
      const sub = JSON.parse(Buffer.from(sent.split('.')[1] || '', 'base64url').toString() || '{}').sub;
      const user = Object.values(users).find(u => u.id === sub);
      return user ? json(200, user) : json(401, {});
    }
    const list = /^\/admin\/users\/([^/]+)\/factors$/u.exec(path);
    if (list) return json(200, Object.values(users).find(u => u.id === list[1])?.factors || []);
    const one = /^\/admin\/users\/([^/]+)\/factors\/(.+)$/u.exec(path);
    if (one && init.method === 'DELETE') {
      const user = Object.values(users).find(u => u.id === one[1]);
      user.factors = (user.factors || []).filter(f => f.id !== decodeURIComponent(one[2]));
      return json(200, {});
    }
    return json(500, {});
  };
  const query = async (_text, params) => ({ rows: Object.values(users).filter(u => u.id === params[0]) });
  const auth = createSupabaseAuth({ url: URL_, publishableKey: 'sb_publishable_X', secretKey: 'sb_secret_X', query, request,
    mfaRequiredFor: async claims => claims.uid === users.admin.id });
  return { auth, calls };
}

test('the assurance level is read from the token; anything unreadable counts as password only', () => {
  assert.equal(tokenAssurance(token('enrolled', 'aal2')).aal, 'aal2');
  assert.deepEqual(tokenAssurance(token('enrolled', 'aal2')).amr.map(e => e.method), ['password', 'totp']);
  for (const bad of ['', 'x', 'a.b.c', jwt({ aal: 'aal3' })]) assert.equal(tokenAssurance(bad).aal, 'aal1');
});

test('accounts without two-factor sign-in work as before', async () => {
  const { auth } = fixture();
  const claims = await auth.verifyIdToken(token('plain'));
  assert.equal(claims.mfa_enrolled, false); assert.equal(claims.aal, 'aal1');
  // An unfinished setup (unverified factor) does not lock the account.
  assert.equal((await auth.verifyIdToken(token('unverified'))).mfa_enrolled, false);
});

test('an enrolled account is refused until the authenticator code was entered', async () => {
  const { auth } = fixture();
  await assert.rejects(auth.verifyIdToken(token('enrolled')), error => error.code === 'auth/mfa-required');
  // Same token again (cached) is still refused.
  await assert.rejects(auth.verifyIdToken(token('enrolled')), error => error.code === 'auth/mfa-required');
  const claims = await auth.verifyIdToken(token('enrolled', 'aal2'));
  assert.equal(claims.mfa_enrolled, true); assert.equal(claims.aal, 'aal2');
  // The old boolean second argument does not switch the check off.
  await assert.rejects(auth.verifyIdToken(token('enrolled'), true), error => error.code === 'auth/mfa-required');
  // Only the recovery endpoint accepts a password-only session.
  assert.equal((await auth.verifyIdToken(token('enrolled'), { allowPendingMfa: true })).aal, 'aal1');
});

test('admins must set up two-factor sign-in', async () => {
  const { auth } = fixture();
  await assert.rejects(auth.verifyIdToken(token('admin')), error => error.code === 'auth/mfa-enrollment-required');
  users.admin.factors = verified;
  try {
    const { auth: again } = fixture();
    await assert.rejects(again.verifyIdToken(token('admin')), error => error.code === 'auth/mfa-required');
    assert.equal((await again.verifyIdToken(token('admin', 'aal2'))).mfa_required, true);
  } finally { delete users.admin.factors; }
});

// In-memory data store with the parts the recovery handlers use.
function memoryDb() {
  const tables = new Map();
  const table = name => { if (!tables.has(name)) tables.set(name, new Map()); return tables.get(name); };
  const ref = (name, id) => ({ name, id,
    get: async () => { const data = table(name).get(id); return { exists: !!data, data: () => data && structuredClone(data) }; },
    set: async data => { table(name).set(id, structuredClone(data)); },
    delete: async () => { table(name).delete(id); } });
  let seq = 0;
  return { tables,
    collection: name => ({ doc: id => ref(name, id), add: async data => { table(name).set(`auto${++seq}`, data); } }),
    runTransaction: async fn => fn({ get: r => r.get(), set: (r, d) => r.set(d), delete: r => r.delete() }) };
}
function response() {
  return { statusCode: 200, body: null, set() { return this; }, status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; } };
}
async function call(handler, tokenValue, body) {
  const res = response();
  await handler({ headers: tokenValue ? { authorization: `Bearer ${tokenValue}` } : {}, body }, res);
  return res;
}

test('recovery codes: format, typing tolerance and hashing', () => {
  const code = generateRecoveryCode();
  assert.match(code, /^[A-HJKMNP-Z2-9]{5}-[A-HJKMNP-Z2-9]{5}$/u);
  assert.equal(normalizeRecoveryCode(` ${code.toLowerCase().replace('-', ' ')} `), code.replace('-', ''));
  assert.equal(hashRecoveryCode(code), hashRecoveryCode(code.toLowerCase()));
  assert.notEqual(hashRecoveryCode(code), code);
});

test('recovery codes are created once, stored as hashes, and need a finished sign-in', async () => {
  const db = memoryDb(); const { auth } = fixture();
  const h = createMfaRecoveryHandlers({ getDb: () => db, auth: () => auth });
  assert.equal((await call(h.generate, token('plain', 'aal1'))).body.code, 'MFA_NOT_ENABLED');
  assert.equal((await call(h.generate, token('enrolled'))).body.code, 'MFA_REQUIRED');
  assert.equal((await call(h.generate, null)).statusCode, 401);
  const res = await call(h.generate, token('enrolled', 'aal2'));
  assert.equal(res.body.codes.length, RECOVERY_CODE_COUNT);
  const stored = db.tables.get('mfa_recovery_codes').get(users.enrolled.id);
  assert.equal(stored.hashes.length, RECOVERY_CODE_COUNT);
  assert.doesNotMatch(JSON.stringify(stored), new RegExp(res.body.codes[0]));
  assert.equal((await call(h.status, token('enrolled', 'aal2'))).body.remaining, RECOVERY_CODE_COUNT);
  // Codes cannot be removed while the authenticator is still on.
  assert.equal((await call(h.remove, token('enrolled', 'aal2'))).statusCode, 409);
});

test('a recovery code turns two-factor sign-in off; wrong codes lock after five tries', async () => {
  const db = memoryDb(); const { auth } = fixture();
  const h = createMfaRecoveryHandlers({ getDb: () => db, auth: () => auth });
  const { codes } = (await call(h.generate, token('enrolled', 'aal2'))).body;
  for (let i = 1; i < MAX_FAILED_ATTEMPTS; i++) assert.equal((await call(h.recover, token('enrolled'), { code: 'AAAAA-AAAAA' })).body.code, 'CODE_INVALID');
  const locked = await call(h.recover, token('enrolled'), { code: 'AAAAA-AAAAA' });
  assert.equal(locked.statusCode, 429);
  // Even the right code waits out the lock.
  assert.equal((await call(h.recover, token('enrolled'), { code: codes[0] })).statusCode, 429);
  db.tables.get('mfa_recovery_codes').get(users.enrolled.id).lockedUntil = new Date(Date.now() - 1).toISOString();
  const ok = await call(h.recover, token('enrolled'), { code: codes[0].toLowerCase() });
  assert.equal(ok.body.mfaDisabled, true);
  assert.deepEqual(users.enrolled.factors, []);
  assert.equal(db.tables.get('mfa_recovery_codes').has(users.enrolled.id), false);
  assert.ok([...db.tables.get('audit_logs').values()].some(row => row.action === 'MFA Recovery Used'));
  users.enrolled.factors = verified;
});

test('each newly checked token is passed to onVerified once (security alerts), with its session id', async () => {
  const seen = [];
  const json = (status, body) => ({ status, text: async () => JSON.stringify(body) });
  const session = '55555555-5555-4555-8555-555555555555';
  const auth = createSupabaseAuth({ url: URL_, publishableKey: 'sb_publishable_X', secretKey: 'sb_secret_X', query: async () => ({ rows: [] }),
    request: async () => json(200, users.plain), onVerified: claims => { seen.push(claims.session_id); } });
  const value = jwt({ sub: users.plain.id, aal: 'aal1', session_id: session });
  await auth.verifyIdToken(value); await auth.verifyIdToken(value);
  assert.deepEqual(seen, [session]);
  // A failing or slow hook never blocks sign-in.
  const slow = createSupabaseAuth({ url: URL_, publishableKey: 'sb_publishable_X', secretKey: 'sb_secret_X', query: async () => ({ rows: [] }),
    request: async () => json(200, users.plain), onVerified: () => { throw new Error('down'); } });
  assert.equal((await slow.verifyIdToken(value)).uid, users.plain.id);
});
