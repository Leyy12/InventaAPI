import test from 'node:test';
import assert from 'node:assert/strict';
import { createSecurityAlerts, describeDevice, ALERTS, ALERT_TYPES, FAILED_LOGIN_THRESHOLD } from '../../services/security-alerts.js';
import { createSecurityHandlers } from '../../services/security-routes.js';
import { createMfaRecoveryHandlers } from '../../services/mfa-recovery.js';

// In-memory data store with the parts the security services use.
function memoryDb() {
  const tables = new Map();
  const table = name => { if (!tables.has(name)) tables.set(name, new Map()); return tables.get(name); };
  const ref = (name, id) => ({ name, id,
    get: async () => { const data = table(name).get(id); return { exists: !!data, data: () => data && structuredClone(data) }; },
    set: async data => { table(name).set(id, structuredClone(data)); },
    delete: async () => { table(name).delete(id); } });
  let seq = 0;
  const query = (name, filters = [], order = null, max = Infinity) => ({
    where: (field, _op, value) => query(name, [...filters, [field, value]], order, max),
    orderBy: (field, dir) => query(name, filters, [field, dir], max),
    limit: n => query(name, filters, order, n),
    get: async () => {
      let rows = [...table(name).entries()].filter(([, d]) => filters.every(([f, v]) => d[f] === v));
      if (order) rows.sort((a, b) => (a[1][order[0]] > b[1][order[0]] ? 1 : -1) * (order[1] === 'desc' ? -1 : 1));
      return { docs: rows.slice(0, max).map(([id, d]) => ({ id, data: () => d })) };
    },
  });
  return { tables, rows: name => [...table(name).values()],
    collection: name => ({ doc: id => ref(name, id), add: async data => { table(name).set(`auto${++seq}`, data); }, ...query(name) }),
    runTransaction: async fn => fn({ get: r => r.get(), set: (r, d) => r.set(d), delete: r => r.delete() }) };
}
function setup({ sessions = {}, users = {} } = {}) {
  const db = memoryDb();
  for (const [uid, data] of Object.entries(users)) db.tables.set('users', new Map([...(db.tables.get('users') || []), [uid, data]]));
  let now = new Date('2026-12-05T02:00:00Z');
  const sent = [];
  const notifier = { notify: async (_db, message) => { sent.push(message); return { created: true, emailed: !!message.email }; } };
  const alerts = createSecurityAlerts({ getDb: () => db, notifier, clock: () => now, log: { warn() {} },
    lookupSession: async id => sessions[id] || null });
  return { db, alerts, sent, advance: ms => { now = new Date(now.getTime() + ms); } };
}
const chromeWin = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const safariIos = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const sid = n => `00000000-0000-4000-8000-00000000000${n}`;

test('devices are told apart by browser and operating system', () => {
  assert.equal(describeDevice(chromeWin).label, 'Chrome on Windows');
  assert.equal(describeDevice(safariIos).label, 'Safari on iOS');
  assert.equal(describeDevice('curl/8.0').browser, 'Script or tool');
  assert.equal(describeDevice(undefined).label, 'Unknown browser on Unknown system');
  assert.equal(describeDevice(chromeWin).key, describeDevice(chromeWin.replace('131.0', '132.0')).key);
});

test('every alert type has a title and a body', () => {
  for (const type of ALERT_TYPES) {
    const alert = ALERTS[type]({ at: new Date(), ip: '203.0.113.9', details: { device: 'Chrome on Windows', attempts: 5, keyName: 'Shop', kind: 'ip', label: '203.0.113.0/24',
      count: 50, codes: '401: 40, 429: 10', average: 12.5 } });
    assert.ok(alert.title && alert.body && alert.severity, type);
    assert.doesNotMatch(alert.body, /undefined/u, type);
  }
});

test('the first device is quiet; a new device sends one alert; the same session is not checked twice', async () => {
  const { db, alerts, sent } = setup({ sessions: {
    [sid(1)]: { ip: '203.0.113.9', userAgent: chromeWin }, [sid(2)]: { ip: '198.51.100.7', userAgent: chromeWin },
    [sid(3)]: { ip: '192.0.2.44', userAgent: safariIos } } });
  const claims = n => ({ uid: 'u1', email: 'shop@inventa.ph', session_id: sid(n) });
  await alerts.sessionSeen(claims(1));
  await alerts.sessionSeen(claims(2)); // same browser, other IP: not a new device
  assert.equal(sent.length, 0);
  await alerts.sessionSeen(claims(3));
  await alerts.sessionSeen(claims(3));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].title, 'New sign-in to your account');
  assert.match(sent[0].body, /Safari on iOS/u); assert.match(sent[0].body, /192\.0\.2\.44/u);
  assert.equal(sent[0].email, 'shop@inventa.ph');
  assert.equal(db.rows('security_events')[0].type, 'new_device');
  assert.ok(db.rows('audit_logs').some(row => row.action === 'Security: New sign-in to your account'));
});

test('five wrong passwords in 15 minutes email the owner and the admins, once per hour', async () => {
  const { alerts, sent, advance } = setup();
  for (let i = 1; i < FAILED_LOGIN_THRESHOLD; i++) await alerts.failedLogin({ userId: 'u1', email: 'a@inventa.ph', ip: '203.0.113.9' });
  assert.equal(sent.length, 0);
  await alerts.failedLogin({ userId: 'u1', email: 'a@inventa.ph', ip: '203.0.113.9' });
  assert.deepEqual(sent.map(m => m.userId), ['u1', 'admin']);
  await alerts.failedLogin({ userId: 'u1', email: 'a@inventa.ph', ip: '203.0.113.9' });
  assert.equal(sent.length, 2, 'throttled');
  advance(61 * 60 * 1000);
  for (let i = 0; i < FAILED_LOGIN_THRESHOLD; i++) await alerts.failedLogin({ userId: 'u1', email: 'a@inventa.ph', ip: '203.0.113.9' });
  assert.equal(sent.length, 4);
});

test('spread-out wrong passwords do not alert', async () => {
  const { alerts, sent, advance } = setup();
  for (let i = 0; i < 10; i++) { await alerts.failedLogin({ userId: 'u1', email: 'a@inventa.ph' }); advance(4 * 60 * 1000); }
  assert.equal(sent.length, 0);
});

test('the same alert type is emailed at most every 15 minutes, but always logged; key changes are never throttled', async () => {
  const { db, alerts, sent, advance } = setup({ users: { u1: { email: 'profile@inventa.ph' } } });
  await alerts.record({ userId: 'u1', type: 'mfa_disabled' });
  await alerts.record({ userId: 'u1', type: 'mfa_disabled' });
  assert.equal(sent.length, 1); assert.equal(sent[0].email, 'profile@inventa.ph');
  assert.equal(db.rows('security_events').length, 2);
  advance(16 * 60 * 1000);
  await alerts.record({ userId: 'u1', type: 'mfa_disabled' });
  assert.equal(sent.length, 2);
  await alerts.record({ userId: 'u1', type: 'api_key_revoked', details: { keyName: 'A' } });
  await alerts.record({ userId: 'u1', type: 'api_key_revoked', details: { keyName: 'B' } });
  assert.equal(sent.length, 4);
  assert.equal((await alerts.recentEvents('u1')).length, 5);
  assert.equal((await alerts.recentEvents('someone-else')).length, 0);
});

test('unknown types and storage failures never throw', async () => {
  const { alerts } = setup();
  assert.deepEqual(await alerts.record({ userId: 'u1', type: 'nope' }), { recorded: false });
  const broken = createSecurityAlerts({ getDb: () => { throw new Error('down'); }, notifier: null, log: { warn() {} } });
  assert.deepEqual(await broken.record({ userId: 'u1', type: 'mfa_enabled' }), { recorded: false });
  await broken.sessionSeen({ uid: 'u1', session_id: sid(1) });
});

function response() {
  return { statusCode: 200, body: null, ended: false, set() { return this; }, status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }, end() { this.ended = true; return this; } };
}

test('failed-login reports: always 204, counted only for real accounts', async () => {
  const counted = [];
  const handlers = createSecurityHandlers({ clientIp: () => '203.0.113.9', log: { warn() {} },
    auth: () => ({ findUserByEmail: async email => email === 'real@inventa.ph' ? { uid: 'u1', email } : null }),
    alerts: async () => ({ failedLogin: async event => counted.push(event) }) });
  for (const email of ['real@inventa.ph', 'nobody@inventa.ph', 'not-an-email', undefined]) {
    const res = response();
    await handlers.failedLogin({ body: { email }, headers: {} }, res);
    assert.equal(res.statusCode, 204); assert.equal(res.body, null);
  }
  assert.deepEqual(counted, [{ userId: 'u1', email: 'real@inventa.ph', ip: '203.0.113.9' }]);
});

test('sign out everywhere revokes sessions and records it; it needs a signed-in user', async () => {
  const revoked = [], recorded = [];
  const handlers = createSecurityHandlers({ clientIp: () => null, log: { warn() {} },
    auth: () => ({ verifyIdToken: async token => { if (token !== 'good') throw new Error('bad'); return { uid: 'u1', email: 'a@inventa.ph' }; },
      revokeRefreshTokens: async uid => revoked.push(uid) }),
    alerts: async () => ({ record: async event => recorded.push(event.type) }) });
  const denied = response();
  await handlers.signOutEverywhere({ headers: { authorization: 'Bearer bad' } }, denied);
  assert.equal(denied.statusCode, 401); assert.deepEqual(revoked, []);
  const ok = response();
  await handlers.signOutEverywhere({ headers: { authorization: 'Bearer good' } }, ok);
  assert.equal(ok.body.success, true); assert.deepEqual(revoked, ['u1']); assert.deepEqual(recorded, ['signed_out_everywhere']);
});

test('turning two-factor sign-in on and off sends alerts', async () => {
  const db = memoryDb(); const recorded = [];
  let enrolled = true;
  const auth = { verifyIdToken: async () => ({ uid: 'u1', email: 'a@inventa.ph', mfa_enrolled: enrolled, aal: enrolled ? 'aal2' : 'aal1' }) };
  const h = createMfaRecoveryHandlers({ getDb: () => db, auth: () => auth, clientIp: () => '203.0.113.9',
    alerts: async () => ({ record: async event => recorded.push(event.type) }) });
  const req = { headers: { authorization: 'Bearer t' } };
  await h.generate(req, response());
  await h.generate(req, response()); // a new set of codes is not "turned on" again
  enrolled = false;
  await h.remove(req, response());
  assert.deepEqual(recorded, ['mfa_enabled', 'mfa_disabled']);
});
