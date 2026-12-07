import test from 'node:test';
import assert from 'node:assert/strict';
import { createUsageMetrics, createAllowanceWarnings, allowanceMessage, statusClass, endpointName, usageMeter,
  setRateLimitHeaders, setRetryAfter, REJECTION_THRESHOLD, SPIKE_MIN_REQUESTS, createAdminUsageHandler } from '../../services/usage-metrics.js';
import { ALERTS } from '../../services/security-alerts.js';

function memoryDb() {
  const tables = new Map();
  const table = name => { if (!tables.has(name)) tables.set(name, new Map()); return tables.get(name); };
  const ref = (name, id) => ({ name, id,
    get: async () => { const data = table(name).get(id); return { exists: !!data, data: () => data && structuredClone(data) }; },
    set: async data => { table(name).set(id, structuredClone(data)); } });
  const ops = { '==': (a, b) => a === b, '>=': (a, b) => a >= b };
  const query = (name, filters = []) => ({
    where: (field, op, value) => query(name, [...filters, [field, op, value]]),
    get: async () => ({ docs: [...table(name).entries()].filter(([, d]) => filters.every(([f, op, v]) => ops[op](d[f], v)))
      .map(([id, d]) => ({ id, data: () => d })) }),
  });
  return { tables, collection: name => ({ doc: id => ref(name, id), ...query(name) }),
    runTransaction: async fn => fn({ get: r => r.get(), set: (r, d) => r.set(d) }) };
}
function setup(start = '2026-12-05T03:10:00Z') {
  const db = memoryDb(); const alerts = [];
  let now = new Date(start);
  const metrics = createUsageMetrics({ getDb: () => db, clock: () => now, log: { warn() {} },
    alerts: async () => ({ record: async event => alerts.push(event) }) });
  return { db, metrics, alerts, set: iso => { now = new Date(iso); } };
}
const req = (statusCode, extra = {}) => ({ userId: 'u1', keyId: 'k1', keyName: 'Shop key', endpoint: '/daas/v1/catalog?q=1', statusCode, ...extra });

test('status classes and endpoint names', () => {
  assert.deepEqual([200, 304, 404, 429, 503].map(statusClass), ['2xx', '3xx', '4xx', '4xx', '5xx']);
  assert.equal(endpointName('/daas/v1/catalog?search=x'), 'catalog');
  assert.equal(endpointName('/daas/v1/sales-feed/'), 'sales-feed');
  assert.equal(endpointName('/daas/v1/__proto__'), 'other');
});

test('each request is counted per key per day by status, code, endpoint and hour', async () => {
  const { db, metrics } = setup();
  await metrics.record(req(200)); await metrics.record(req(200)); await metrics.record(req(429));
  await metrics.record(req(200, { endpoint: '/daas/v1/sales' }));
  const row = db.tables.get('api_usage_daily').get('k1_2026-12-05');
  assert.equal(row.total, 4);
  assert.deepEqual(row.status, { '2xx': 3, '4xx': 1 });
  assert.deepEqual(row.codes, { 200: 3, 429: 1 });
  assert.deepEqual(row.endpoints, { catalog: 3, sales: 1 });
  assert.deepEqual(row.hours, { '03': 4 });
  assert.equal(await metrics.record({ statusCode: 200 }), null, 'no key, not counted');
});

test('account usage: daily series, per key, today, month and error rate', async () => {
  const { metrics, set } = setup('2026-11-30T10:00:00Z');
  await metrics.record(req(200));
  set('2026-12-04T10:00:00Z'); await metrics.record(req(200)); await metrics.record(req(500));
  set('2026-12-05T01:00:00Z');
  await metrics.record(req(200)); await metrics.record(req(404));
  await metrics.record(req(200, { keyId: 'k2', keyName: 'Second' }));
  await metrics.record(req(200, { userId: 'someone-else', keyId: 'k9' }));
  const usage = await metrics.accountUsage('u1', { days: 7 });
  assert.equal(usage.daily.length, 7);
  assert.equal(usage.daily.at(-1).day, '2026-12-05');
  assert.deepEqual(usage.daily.at(-1), { day: '2026-12-05', total: 3, success: 2, clientErrors: 1, serverErrors: 0 });
  assert.equal(usage.today, 3); assert.equal(usage.month, 5); assert.equal(usage.period, 6);
  assert.equal(usage.errorRate, 33.33);
  assert.deepEqual(usage.keys.map(k => [k.keyId, k.today, k.month, k.period]), [['k1', 2, 4, 5], ['k2', 1, 1, 1]]);
  assert.equal(usage.hoursToday[1], 3);
  assert.equal((await metrics.accountUsage('u1', { days: 999 })).days, 90);
});

test('50 refused requests in one hour send one alert', async () => {
  const { metrics, alerts } = setup();
  for (let i = 0; i < REJECTION_THRESHOLD + 10; i++) await metrics.record(req(i % 2 ? 401 : 429));
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].type, 'api_key_rejections');
  assert.match(alerts[0].details.codes, /401: \d+, 429: \d+|429: \d+, 401: \d+/u);
});

test('a jump to 3x the usual hour sends a spike alert; new keys and normal traffic do not', async () => {
  const { db, metrics, alerts } = setup();
  for (let i = 0; i < SPIKE_MIN_REQUESTS; i++) await metrics.record(req(200));
  assert.equal(alerts.length, 0, 'no history yet');
  // History: 7 days of 24 requests a day (1 per hour on average).
  for (let d = 1; d <= 7; d++) {
    const day = new Date(Date.parse('2026-12-05T00:00:00Z') - d * 86400000).toISOString().slice(0, 10);
    db.tables.get('api_usage_daily').set(`k2_${day}`, { userId: 'u1', keyId: 'k2', day, total: 24 });
  }
  for (let i = 0; i < SPIKE_MIN_REQUESTS; i++) await metrics.record(req(200, { keyId: 'k2' }));
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].type, 'api_key_spike');
  assert.equal(alerts[0].details.count, SPIKE_MIN_REQUESTS); assert.equal(alerts[0].details.average, 1);
  // A busy key whose usual hour is 100 is not a spike at 100 or 200.
  for (let d = 1; d <= 7; d++) {
    const day = new Date(Date.parse('2026-12-05T00:00:00Z') - d * 86400000).toISOString().slice(0, 10);
    db.tables.get('api_usage_daily').set(`k3_${day}`, { userId: 'u1', keyId: 'k3', day, total: 2400 });
  }
  for (let i = 0; i < 2 * SPIKE_MIN_REQUESTS; i++) await metrics.record(req(200, { keyId: 'k3' }));
  assert.equal(alerts.length, 1);
});

test('alert texts for the usage alerts', () => {
  for (const type of ['api_key_rejections', 'api_key_spike']) {
    const alert = ALERTS[type]({ at: new Date(), details: { keyName: 'Shop key', count: 50, codes: '429: 50', average: 2.5 } });
    assert.ok(alert.title); assert.doesNotMatch(alert.body, /undefined/u);
  }
});

test('allowance warnings at 80% and 100%, once per window', async () => {
  const sent = [];
  const db = memoryDb();
  db.tables.set('users', new Map([['u1', { email: 'shop@inventa.ph' }]]));
  const check = createAllowanceWarnings({ getDb: () => db, log: { warn() {} },
    notifier: { notify: async (_db, message) => { sent.push(message); return { created: true, emailed: true }; } } });
  const daily = used => ({ window: '2026-12-05', used, limit: 500, remaining: 500 - used, resetsAt: '2026-12-06T00:00:00.000Z' });
  await check('u1', daily(399));
  assert.equal(sent.length, 0);
  await check('u1', daily(400)); await check('u1', daily(450));
  assert.equal(sent.length, 1); assert.equal(sent[0].id, 'usage80_u1_2026-12-05'); assert.equal(sent[0].email, 'shop@inventa.ph');
  await check('u1', daily(500)); await check('u1', daily(500));
  assert.equal(sent.length, 2); assert.equal(sent[1].title, 'Daily allowance used up');
  await check('u1', { ...daily(400), window: '2026-12-06' });
  assert.equal(sent.length, 3, 'new day, new warning');
  await check('u1', { used: 10, limit: null, unlimited: true });
  assert.equal(sent.length, 3);
  const monthly = allowanceMessage(80, { used: 12000, limit: 15000, period: 'monthly', unit: 'products', resetsAt: '2027-01-01T00:00:00.000Z' });
  assert.match(monthly.body, /12,000 of 15,000 products/u); assert.match(monthly.body, /this month's product allowance/u);
});

function fakeRes() {
  const headers = {}; const listeners = {};
  return { headers, statusCode: 200, set(name, value) { headers[name] = value; return this; },
    on(event, fn) { listeners[event] = fn; }, finish() { listeners.finish?.(); } };
}

test('rate-limit headers and Retry-After', () => {
  const res = fakeRes();
  setRateLimitHeaders(res, { used: 120, limit: 500, remaining: 380, resetsAt: '2026-12-06T00:00:00.000Z' });
  assert.deepEqual(res.headers, { 'X-RateLimit-Reset': String(Date.parse('2026-12-06T00:00:00Z') / 1000), 'X-RateLimit-Limit': '500', 'X-RateLimit-Remaining': '380' });
  const unlimited = fakeRes(); setRateLimitHeaders(unlimited, { used: 5, limit: null, unlimited: true });
  assert.equal(unlimited.headers['X-RateLimit-Limit'], 'unlimited');
  const retry = fakeRes(); setRetryAfter(retry, '2026-12-06T00:00:00.000Z', new Date('2026-12-05T23:59:00Z'));
  assert.equal(retry.headers['Retry-After'], '60');
});

test('the meter counts finished responses of recognised keys only', async () => {
  const recorded = [];
  const meter = usageMeter({ metrics: async () => ({ record: async event => recorded.push(event) }) });
  const res = fakeRes(); const request = { originalUrl: '/daas/v1/catalog' };
  meter(request, res, () => {});
  request.apiKeyData = { id: 'k1', userId: 'u1', name: 'Shop key' }; res.statusCode = 429;
  res.finish();
  const anonymous = fakeRes(); meter({ originalUrl: '/daas/v1/catalog' }, anonymous, () => {}); anonymous.finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(recorded, [{ userId: 'u1', keyId: 'k1', keyName: 'Shop key', endpoint: '/daas/v1/catalog', statusCode: 429 }]);
});

// Admin → API Usage: every account's usage, with the same totals as the customer view.
async function adminFixture() {
  const ctx = setup('2026-11-20T10:00:00Z');
  await ctx.metrics.record(req(200)); // u1, outside a 7-day window
  ctx.set('2026-12-03T09:00:00Z');
  await ctx.metrics.record(req(200, { userId: 'u2', keyId: 'k5', keyName: 'Pharmacy app' }));
  await ctx.metrics.record(req(429, { userId: 'u2', keyId: 'k5' }));
  ctx.set('2026-12-05T02:00:00Z');
  await ctx.metrics.record(req(200)); await ctx.metrics.record(req(200, { keyId: 'k2' })); await ctx.metrics.record(req(500));
  await ctx.metrics.record(req(401, { userId: 'gone', keyId: 'k8' }));
  ctx.db.tables.set('users', new Map([['u1', { businessName: 'Corner Mart', email: 'owner@corner.ph', plan: 'pro' }],
    ['u2', { fullName: 'Ana Cruz', email: 'ana@rx.ph', plan: 'pro_max' }]]));
  return ctx;
}
const respond = () => {
  const res = { statusCode: 200, headers: {}, body: null };
  res.set = (k, v) => { res.headers[k] = v; return res; };
  res.status = code => { res.statusCode = code; return res; };
  res.json = body => { res.body = body; return res; };
  return res;
};

test('admin usage: totals of every account, and one line per account', async () => {
  const { metrics } = await adminFixture();
  const all = await metrics.allUsage({ days: 7 });
  assert.equal(all.period, 6, 'the November request is outside the 7 days');
  assert.equal(all.today, 4);
  assert.equal(all.daily.length, 7);
  assert.deepEqual(all.daily.find(d => d.day === '2026-12-03'), { day: '2026-12-03', total: 2, success: 1, clientErrors: 1, serverErrors: 0 });
  assert.deepEqual(all.codes, { 200: 3, 401: 1, 429: 1, 500: 1 });
  assert.deepEqual(all.accounts.map(a => a.userId), ['u1', 'u2', 'gone'], 'busiest first');
  const u1 = all.accounts[0];
  assert.deepEqual({ ...u1 }, { userId: 'u1', today: 3, month: 3, period: 3, errors: 1, refused: 0, keys: 2, lastDay: '2026-12-05', errorRate: 33.33 });
  const u2 = all.accounts[1];
  assert.equal(u2.refused, 1); assert.equal(u2.today, 0); assert.equal(u2.lastDay, '2026-12-03'); assert.equal(u2.errorRate, 50);
  // The admin totals agree with each account's own view.
  for (const line of all.accounts) {
    const own = await metrics.accountUsage(line.userId, { days: 7 });
    assert.equal(own.period, line.period); assert.equal(own.today, line.today); assert.equal(own.month, line.month);
  }
  assert.equal((await metrics.allUsage({ days: 30 })).period, 7);
});

test('admin usage endpoint: names, emails and plans; deleted accounts marked; bad parameters refused', async () => {
  const { db, metrics } = await adminFixture();
  const handler = createAdminUsageHandler({ getDb: () => db, metrics: async () => metrics, log: { warn() {} } });
  const res = respond();
  await handler({ query: { days: '7' } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.equal(res.body.accountCount, 3); assert.equal(res.body.truncated, false);
  assert.deepEqual(res.body.accounts.map(a => [a.name, a.email, a.plan, a.deleted]),
    [['Corner Mart', 'owner@corner.ph', 'pro', false], ['Ana Cruz', 'ana@rx.ph', 'pro_max', false], [null, null, null, true]]);
  const fallback = respond();
  await handler({ query: {} }, fallback);
  assert.equal(fallback.body.days, 30);
  for (const [query, code] of [[{ days: '0' }, 'INVALID_DAYS'], [{ days: '91' }, 'INVALID_DAYS'], [{ days: '7.5' }, 'INVALID_DAYS'],
    [{ days: 'abc' }, 'INVALID_DAYS'], [{ user: 'u1' }, 'UNKNOWN_FIELD']]) {
    const bad = respond();
    await handler({ query }, bad);
    assert.equal(bad.statusCode, 400, JSON.stringify(query)); assert.equal(bad.body.code, code);
  }
  const down = respond();
  await createAdminUsageHandler({ getDb: () => db, metrics: async () => { throw new Error('db down'); }, log: { warn() {} } })({ query: {} }, down);
  assert.equal(down.statusCode, 503); assert.equal(down.body.code, 'UNAVAILABLE');
});

test('admin usage route is admins only, and the panel links to it', async () => {
  const { readFileSync } = await import('node:fs');
  const read = file => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
  assert.match(read('routes/admin.js'), /router\.get\('\/usage', verifyAuthToken, requireAdmin, createAdminUsageHandler\(/u);
  assert.match(read('admin-panel/src/components/layout/AdminSidebar.tsx'), /href: "\/usage"/u);
  assert.match(read('admin-panel/src/app/usage/page.tsx'), /\/api\/v1\/admin\/usage\?days=/u);
});
