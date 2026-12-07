// Each limit is reached at the right number: the last allowed request succeeds and
// the next one is refused with 429 (or the matching error), using the real code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { memoryStore, invoke } from '../adviser/r2a/memory-store.mjs';
import { createFreeTrialHandlers } from '../../services/free-trial.js';
import {
  LIMITS, DAAS_IP_LIMIT, APP_IP_LIMIT, TRIAL_MAX_PRODUCTS, PRO_MONTHLY_PRODUCT_LIMIT, PRO_MAX_MONTHLY_PRODUCT_LIMIT,
  REPEAT_GUARD_WINDOW_MS, TRIAL_DAYS,
} from '../../functions/system-limits.mjs';
import { trialCatalogChangeAllowed, monthlyProductLimit } from '../../functions/entitlement-limits.mjs';
import { DEFAULT_REQUEST_LIMITS, newRequestContract } from '../../functions/request-limit-policy.mjs';
import { consumeAccountQuota } from '../../services/account-quota.js';
import { chargeMonthlyProducts } from '../../services/paid-monthly-quota.js';
import { issueCredential } from '../../services/api-key-security.js';
import { createIpRateLimiter } from '../../services/rate-limit-client-ip.js';
import { createRepeatGuard } from '../../services/daas-repeat-guard.js';

const now = new Date('2026-12-05T12:00:00Z');

function account(plan) {
  return { uid: 'customer', role: 'Developer', businessSegment: 'Grocery', selectedSegment: 'Grocery', plan,
    apiRequestLimit: plan === 'Pro Max' ? null : 50, subscription_status: 'active',
    subscriptionStartedAt: plan === 'Free' ? null : '2026-12-01T00:00:00Z', subscriptionExpiresAt: plan === 'Free' ? null : '2027-01-01T00:00:00Z' };
}
function fixture({ plan = 'Pro', trialLimit = null } = {}) {
  const key = issueCredential();
  const paidKey = plan === 'Pro Max' ? 'pro_max' : 'pro';
  const db = memoryStore({
    'users/customer': account(plan),
    'system/settings': { planRequestLimits: { ...DEFAULT_REQUEST_LIMITS, ...(trialLimit ? { free_trial: trialLimit } : {}) } },
    'account_api_usage/customer': { window: '2026-12-05', used: 0 },
    ...(plan === 'Free' ? {} : { 'account_request_contracts/customer': { version: 1, plans: { [paidKey]: newRequestContract(paidKey === 'pro' ? 500 : null) } } }),
    [`api_keys/${key.id}`]: { ...key.stored, userId: 'customer', status: 'active', linkedProductIds: [] },
  });
  const consume = () => consumeAccountQuota(db, { keyId: key.id, userId: 'customer', credential: key.credential, clock: () => now });
  return { db, consume };
}
const monthlyId = 'account_paid_monthly_usage/customer_2026-12_account';
const is429 = error => error.status === 429;

test('the published limits match the numbers the code enforces', () => {
  assert.equal(LIMITS.plans.free_trial.maxProducts, 50);
  assert.equal(LIMITS.plans.free_trial.days, 7);
  assert.equal(LIMITS.plans.pro.monthlyProducts, monthlyProductLimit('pro'));
  assert.equal(LIMITS.plans.pro_max.monthlyProducts, monthlyProductLimit('pro_max'));
  assert.deepEqual(LIMITS.rateLimits.find(r => r.id === 'daas_ip'), { id: 'daas_ip', label: 'Product API (/daas)', max: 60, windowSeconds: 60, per: 'IP address' });
  assert.equal(LIMITS.rateLimits.find(r => r.id === 'app_ip').max, 300);
  assert.equal(LIMITS.requests.maxBodyBytes, 10 * 1024 * 1024);
  assert.equal(LIMITS.requests.repeatWindowSeconds, REPEAT_GUARD_WINDOW_MS / 1000);
  assert.equal(TRIAL_DAYS, 7);
  assert.doesNotThrow(() => JSON.stringify(LIMITS));
});

for (const [plan, limit] of [['Pro', PRO_MONTHLY_PRODUCT_LIMIT], ['Pro Max', PRO_MAX_MONTHLY_PRODUCT_LIMIT]]) {
  test(`${plan}: product ${limit - 1} and ${limit} are delivered, product ${limit + 1} gets 429`, async () => {
    const f = fixture({ plan });
    f.db.seed(monthlyId, { window: '2026-12', used: limit - 2 });
    for (const expected of [limit - 1, limit]) {
      const admitted = await f.consume();
      const charged = await chargeMonthlyProducts(f.db, { ...admitted.productCharge, items: [{ segment: 'Grocery', cost: 1 }], clock: () => now });
      assert.equal(charged.granted, 1);
      assert.equal(charged.usage.used, expected);
    }
    await assert.rejects(f.consume(), error => is429(error) && error.details?.quota?.remaining === 0
      && error.details.quota.resetsAt === '2027-01-01T00:00:00.000Z' && new RegExp(limit.toLocaleString('en-US')).test(error.message));
    assert.equal(f.db.read(monthlyId).used, limit, 'never more than the allowance');
  });
}

test('a page bigger than what is left is cut to fit exactly at the limit', async () => {
  const f = fixture();
  f.db.seed(monthlyId, { window: '2026-12', used: PRO_MONTHLY_PRODUCT_LIMIT - 3 });
  const admitted = await f.consume();
  const charged = await chargeMonthlyProducts(f.db, { ...admitted.productCharge, items: [{ segment: 'Grocery', cost: 5 }], clock: () => now });
  assert.equal(charged.granted, 3);
  assert.equal(f.db.read(monthlyId).used, PRO_MONTHLY_PRODUCT_LIMIT);
});

test('daily request allowance: requests 499 and 500 succeed, 501 gets 429', async () => {
  const f = fixture({ plan: 'Free', trialLimit: 500 });
  const trials = createFreeTrialHandlers({ getDb: () => f.db, verifyIdToken: async () => ({ uid: 'customer' }), clock: () => now });
  assert.equal((await invoke(trials.session, { token: 'synthetic' })).statusCode, 200);
  f.db.seed('account_api_usage/customer', { window: '2026-12-05', used: 498 });
  assert.equal((await f.consume()).usage.used, 499);
  const last = await f.consume();
  assert.deepEqual([last.usage.used, last.usage.limit, last.usage.remaining], [500, 500, 0]);
  await assert.rejects(f.consume(), error => is429(error) && error.details.quota.limit === 500 && error.details.quota.resetsAt === '2026-12-06T00:00:00.000Z');
  assert.equal(f.db.read('account_api_usage/customer').used, 500);
});

test(`Free Trial: ${TRIAL_MAX_PRODUCTS} products are allowed, ${TRIAL_MAX_PRODUCTS + 1} are refused`, () => {
  const ids = n => Array.from({ length: n }, (_, i) => `p${i}`);
  assert.equal(trialCatalogChangeAllowed(ids(49), ids(50)), true);
  assert.equal(trialCatalogChangeAllowed(ids(50), ids(51)), false);
});

async function withLimiter(options, run) {
  const app = express();
  const { verifyClientIp, limiter } = createIpRateLimiter({ vercel: true, ...options });
  app.get('/daas/v1/health', verifyClientIp, limiter, (_req, res) => res.json({ ok: true }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/daas/v1/health`;
  try { await run(ip => fetch(url, { headers: { 'x-vercel-forwarded-for': ip, 'x-forwarded-for': ip } })); }
  finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}

for (const [name, limit] of [['product API', DAAS_IP_LIMIT], ['dashboard API', APP_IP_LIMIT]]) {
  test(`IP limit (${name}): request ${limit.max} succeeds, ${limit.max + 1} gets 429 with Retry-After`, async () => {
    await withLimiter(limit, async call => {
      for (let i = 1; i < limit.max; i++) assert.equal((await call('203.0.113.7')).status, 200);
      const last = await call('203.0.113.7');
      assert.equal(last.status, 200);
      assert.equal(last.headers.get('ratelimit-remaining'), '0');
      const over = await call('203.0.113.7');
      assert.equal(over.status, 429);
      assert.ok(Number(over.headers.get('retry-after')) > 0);
      assert.match((await over.json()).error, new RegExp(`Maximum ${limit.max} requests per minute`));
      assert.equal((await call('203.0.113.8')).status, 200, 'another IP is counted separately');
    });
  });
}

test(`the same request within ${REPEAT_GUARD_WINDOW_MS} ms is answered once; at ${REPEAT_GUARD_WINDOW_MS} ms it is new`, async () => {
  let at = 0, handled = 0;
  const guard = createRepeatGuard({ windowMs: REPEAT_GUARD_WINDOW_MS, now: () => at });
  const call = () => new Promise(resolve => {
    const res = { statusCode: 200, headers: {}, set(k, v) { this.headers[k] = v; return this; }, status(code) { this.statusCode = code; return this; },
      json(body) { resolve({ reused: this.headers['X-Inventa-Repeat'] === 'reused', body }); return this; }, on() {} };
    guard({ method: 'GET', headers: { 'x-api-key': 'key' }, originalUrl: '/daas/v1/catalog' }, res, () => { handled++; res.json({ n: handled }); });
  });
  assert.equal((await call()).reused, false);
  at = REPEAT_GUARD_WINDOW_MS - 1;
  assert.deepEqual(await call(), { reused: true, body: { n: 1 } });
  at = REPEAT_GUARD_WINDOW_MS;
  assert.deepEqual(await call(), { reused: false, body: { n: 2 } });
  assert.equal(handled, 2);
});
