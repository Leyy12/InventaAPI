// Admin sign-in confirmed with an emailed code instead of an authenticator app.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSupabaseAuth } from '../../services/supabase-auth.js';
import { createMfaEmailHandlers, emailConfirmedSession, EMAIL_CODE_MAX_TRIES, EMAIL_CODE_RESEND_MS } from '../../services/mfa-email.js';

const URL_ = 'https://abcdefghijklmnopqrst.supabase.co';
const SESSION = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_SESSION = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const jwt = payload => `h.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.s`;
const users = {
  admin: { id: '44444444-4444-4444-8444-444444444444', email: 'admin@inventa.ph', app_metadata: {} },
  appAdmin: { id: '55555555-5555-4555-8555-555555555555', email: 'app@inventa.ph', app_metadata: {},
    factors: [{ id: 'f1', factor_type: 'totp', status: 'verified' }] },
  customer: { id: '66666666-6666-4666-8666-666666666666', email: 'shop@inventa.ph', app_metadata: {} },
};
const token = (name, session = SESSION) => jwt({ sub: users[name].id, aal: 'aal1', session_id: session, amr: [{ method: 'password', timestamp: 1 }] });

function memoryDb() {
  const tables = new Map();
  const table = name => { if (!tables.has(name)) tables.set(name, new Map()); return tables.get(name); };
  const ref = (name, id) => ({ get: async () => { const data = table(name).get(id); return { exists: !!data, data: () => data && structuredClone(data) }; },
    set: async data => { table(name).set(id, structuredClone(data)); } });
  return { tables, collection: name => ({ doc: id => ref(name, id), add: async data => { table(name).set(String(Math.random()), data); } }),
    runTransaction: async fn => fn({ get: r => r.get(), set: (r, d) => r.set(d) }) };
}

function setup() {
  const db = memoryDb();
  const json = (status, body) => ({ status, text: async () => JSON.stringify(body) });
  const request = async url => {
    const path = url.slice(`${URL_}/auth/v1`.length);
    if (path === '/user') return null;
    return json(200, []);
  };
  const auth = createSupabaseAuth({ url: URL_, publishableKey: 'sb_publishable_X', secretKey: 'sb_secret_X',
    query: async () => ({ rows: [] }),
    request: async (url, init) => {
      const path = url.slice(`${URL_}/auth/v1`.length);
      if (path === '/user') {
        const sub = JSON.parse(Buffer.from(init.headers.Authorization.slice(7).split('.')[1], 'base64url').toString()).sub;
        const user = Object.values(users).find(u => u.id === sub);
        return user ? json(200, user) : json(401, {});
      }
      return request(url);
    },
    mfaRequiredFor: async claims => [users.admin.id, users.appAdmin.id].includes(claims.uid),
    emailSecondFactor: async claims => emailConfirmedSession(db.tables.get('mfa_email_codes')?.get(claims.session_id), { uid: claims.uid, sessionId: claims.session_id }) });
  const mail = [];
  let now = new Date('2026-12-07T12:00:00Z');
  let next = 123456;
  const h = createMfaEmailHandlers({ getDb: () => db, auth: () => auth, sendEmail: async message => { mail.push(message); },
    clock: () => now, random: () => next });
  const call = async (handler, tok, body) => {
    const res = { statusCode: 200, body: null, set() { return this; }, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    await handler({ headers: { authorization: `Bearer ${tok}` }, body }, res);
    return res;
  };
  return { db, auth, h, mail, call, tick: ms => { now = new Date(now.getTime() + ms); }, nextCode: c => { next = c; } };
}

test('an admin without an authenticator app signs in with a code sent to their own email', async () => {
  const { auth, h, mail, call, db } = setup();
  await assert.rejects(auth.verifyIdToken(token('admin')), e => e.code === 'auth/mfa-enrollment-required');
  const sent = await call(h.send, token('admin'));
  assert.equal(sent.statusCode, 200, JSON.stringify(sent.body));
  assert.equal(sent.body.sentTo, 'a•••@inventa.ph');
  assert.equal(mail.length, 1);
  assert.equal(mail[0].to, users.admin.email);
  assert.match(mail[0].text, /123456/);
  assert.doesNotMatch(JSON.stringify(db.tables.get('mfa_email_codes').get(SESSION)), /123456/, 'only a hash is stored');
  assert.equal((await call(h.verify, token('admin'), { code: '123 456' })).body.confirmed, true);
  // The session is now accepted everywhere.
  assert.equal((await auth.verifyIdToken(token('admin'))).email_mfa, true);
  // A new sign-in (another session) needs its own code.
  await assert.rejects(auth.verifyIdToken(token('admin', OTHER_SESSION)), e => e.code === 'auth/mfa-enrollment-required');
});

test('wrong codes: five tries, then a new code is needed; codes expire after 10 minutes', async () => {
  const { h, call, tick, nextCode } = setup();
  await call(h.send, token('admin'));
  for (let i = 1; i < EMAIL_CODE_MAX_TRIES; i++) assert.equal((await call(h.verify, token('admin'), { code: '000000' })).body.code, 'CODE_INVALID');
  assert.equal((await call(h.verify, token('admin'), { code: '000000' })).statusCode, 429);
  assert.equal((await call(h.verify, token('admin'), { code: '123456' })).statusCode, 429, 'even the right code needs a new one');
  // Resend waits a minute.
  assert.equal((await call(h.send, token('admin'))).body.code, 'EMAIL_CODE_WAIT');
  tick(EMAIL_CODE_RESEND_MS); nextCode(654321);
  assert.equal((await call(h.send, token('admin'))).statusCode, 200);
  tick(10 * 60 * 1000);
  assert.equal((await call(h.verify, token('admin'), { code: '654321' })).body.code, 'CODE_EXPIRED');
  assert.equal((await call(h.verify, token('admin'), { code: '12345' })).body.code, 'CODE_INVALID');
});

test('email codes are only for admins without an authenticator app', async () => {
  const { h, call, mail } = setup();
  assert.equal((await call(h.send, token('customer'))).statusCode, 409);
  assert.equal((await call(h.send, token('appAdmin'))).statusCode, 409);
  assert.equal(mail.length, 0);
  assert.equal((await call(h.send, 'not-a-token')).statusCode, 401);
});

test('a confirmation from one admin session does not carry to another account', () => {
  const data = { userId: users.admin.id, sessionId: SESSION, verifiedAt: '2026-12-07T12:00:00Z' };
  assert.equal(emailConfirmedSession(data, { uid: users.admin.id, sessionId: SESSION }), true);
  assert.equal(emailConfirmedSession(data, { uid: users.customer.id, sessionId: SESSION }), false);
  assert.equal(emailConfirmedSession({ ...data, verifiedAt: null }, { uid: users.admin.id, sessionId: SESSION }), false);
});
