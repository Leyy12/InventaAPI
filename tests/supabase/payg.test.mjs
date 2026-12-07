// Pay as you go (checklist item 9): prepaid credit at ₱50 per 1,000 products.
// Part 1 runs the real checkout and webhook fulfilment over the in-memory store
// used by the payment tests: top-up packs, crediting, duplicates, tampering and
// switching between Pay as you go and the monthly plans.
// Part 2 runs the real app (server.js) against a real Postgres: what the catalog
// deducts, repeats being free, a partial last page, the 402 at zero, the 429 at the
// spending cap, concurrent requests, low-balance warnings and the balance endpoint.
//   TEST_DATABASE_URL=postgres://postgres@localhost:5433/inventa_test node --test tests/supabase/payg.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { PAYG_TOP_UPS, PRO_PURCHASE, matchesPurchase, purchaseForIntent, PaymentError } from '../../services/payment-contract.js';
import { checkoutPayload } from '../../services/paymongo-checkout.js';
import { createPaymentHandlers } from '../../services/payment-checkout.js';
import { fulfillPayment } from '../../services/payment-webhook.js';
import { evaluateEntitlement, PAYG_PLAN } from '../../functions/subscription-lifecycle.mjs';
import { resolveRequestContracts } from '../../functions/request-contract-evidence.mjs';
import { readCredits, paygBudget, balanceWarning, monthEstimate, createPaygHandlers, balanceMessage } from '../../services/payg-credits.js';
import { PAYG_CENTAVOS_PER_PRODUCT, PAYG_TOP_UP_CENTAVOS } from '../../functions/entitlement-limits.mjs';
import { LIMITS } from '../../functions/system-limits.mjs';
import { memoryStore, invoke } from '../adviser/phase2b1/memory-store.mjs';

const NOW = new Date('2026-12-07T12:00:00.000Z');
const ORDER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const free = { uid: 'owner', role: 'Developer', plan: 'Free', apiRequestLimit: 50, businessSegment: 'Grocery' };
const pro = { ...free, plan: 'Pro', apiRequestLimit: 5000, subscription_status: 'active',
  subscriptionStartedAt: '2026-12-01T12:00:00.000Z', subscriptionExpiresAt: '2026-12-31T12:00:00.000Z' };
const config = { mode: 'test', secretKey: 'sk_test_synthetic', webhookSecret: 'synthetic-only', dashboardUrl: 'https://customer.example' };

function shop(account = free, extra = {}) {
  const db = memoryStore({ 'users/owner': account, ...extra,
    ...(['Pro', 'Pro Max'].includes(account.plan) ? { 'account_request_contracts/owner': { version: 1, plans: {
      [account.plan === 'Pro Max' ? 'pro_max' : 'pro']: { version: 1, period: 'utc_daily', limit: account.plan === 'Pro Max' ? null : 500 } } } } : {}) });
  let orders = 0;
  const ids = ['cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'];
  const payment = createPaymentHandlers({ getDb: () => db, verifyIdToken: async () => ({ uid: 'owner' }), getConfig: () => config,
    clock: () => NOW, newOrderId: () => ids[orders++],
    createSession: async ({ order }) => ({ sessionId: `cs_${order.id.slice(0, 4)}`, paymentIntentId: `pi_${order.id.slice(0, 4)}`, checkoutUrl: 'https://checkout.paymongo.com/test' }) });
  const pay = async (plan, n) => {
    const started = await invoke(payment.checkout, { body: { plan } });
    assert.equal(started.statusCode, 200, JSON.stringify(started.body));
    const id = started.body.orderId.slice(0, 4);
    return fulfillPayment(db, { mode: 'test', eventId: `evt_${id}${n}`, sessionId: `cs_${id}`, paymentIntentId: `pi_${id}`,
      paymentId: `pay_${id}${n}`, amount: started.body.amount, currency: 'PHP' }, NOW);
  };
  return { db, payment, pay };
}

test('the price list: ₱50 per 1,000 products, top-ups of ₱100, ₱500 and ₱1,000', () => {
  assert.equal(PAYG_CENTAVOS_PER_PRODUCT * 1000, 5000);
  assert.deepEqual(PAYG_TOP_UP_CENTAVOS, [10000, 50000, 100000]);
  assert.deepEqual(Object.keys(PAYG_TOP_UPS), ['payg_100', 'payg_500', 'payg_1000']);
  assert.deepEqual(PAYG_TOP_UPS.payg_100, { planId: 'payg', intent: 'payg_100', plan: 'Pay as you go', amount: 10000,
    currency: 'PHP', durationDays: null, apiRequestLimit: null, credit: 10000 });
  assert.equal(purchaseForIntent('payg'), null, 'a pack must be named');
  assert.equal(matchesPurchase({ ...PAYG_TOP_UPS.payg_500, requestAllowance: undefined }), true);
  assert.equal(matchesPurchase({ ...PAYG_TOP_UPS.payg_500, credit: 100000 }), false, 'credit cannot differ from the pack');
  assert.equal(matchesPurchase({ ...PAYG_TOP_UPS.payg_500, amount: 10000 }), false);
  const payload = checkoutPayload({ id: ORDER, ...PAYG_TOP_UPS.payg_1000 }, config.dashboardUrl).data.attributes;
  assert.equal(payload.line_items[0].amount, 100000);
  assert.match(payload.line_items[0].name, /Pay-as-you-go top-up ₱1,000/u);
  assert.equal(payload.metadata.intent, 'payg_1000');
  assert.equal(LIMITS.plans.payg.pricePerThousandCentavos, 5000);
  assert.equal(LIMITS.plans.payg.monthlyProducts, null);
});

test('a top-up from Free credits the balance and makes the account Pay as you go, once', async () => {
  const env = shop();
  assert.deepEqual(await env.pay('payg_100', 1), { duplicate: false, topUp: true });
  const account = env.db.read('users/owner');
  assert.equal(account.plan, PAYG_PLAN);
  assert.equal(account.subscription_status, 'active');
  assert.equal(env.db.read('account_credits/owner').balance, 10000);
  assert.equal(env.db.read('account_credits/owner').lastTopUpBalance, 10000);
  const entitlement = evaluateEntitlement(account, NOW);
  assert.equal(entitlement.activePayg, true);
  assert.equal(entitlement.expiresAt, null, 'prepaid credit does not expire');
  // The same verified payment again: nothing more is added.
  const order = env.db.read(`payment_orders/${ORDER}`);
  assert.deepEqual(await fulfillPayment(env.db, { mode: 'test', eventId: 'evt_cccc1', sessionId: order.sessionId, paymentIntentId: order.paymentIntentId,
    paymentId: 'pay_cccc1', amount: 10000, currency: 'PHP' }, NOW), { duplicate: true });
  assert.equal(env.db.read('account_credits/owner').balance, 10000);
  assert.equal(env.db.read(`transactions/paymongo_test_pay_cccc1`).credit, 10000);
});

test('the client cannot change a pack, and a wrong amount is not credited', async () => {
  for (const body of [{ plan: 'payg' }, { plan: 'payg_100', amount: 100 }, { plan: 'payg_100', credit: 1000000 },
    { plan: 'payg_250' }, { plan: 'payg_500', currency: 'USD' }]) {
    const env = shop();
    assert.ok((await invoke(env.payment.checkout, { body })).statusCode >= 400, JSON.stringify(body));
  }
  const env = shop();
  const started = await invoke(env.payment.checkout, { body: { plan: 'payg_500' } });
  await assert.rejects(fulfillPayment(env.db, { mode: 'test', eventId: 'evt_x', sessionId: 'cs_cccc', paymentIntentId: 'pi_cccc',
    paymentId: 'pay_x', amount: 10000, currency: 'PHP' }, NOW), error => error.code === 'ORDER_MISMATCH');
  assert.equal(env.db.read('account_credits/owner'), undefined);
  assert.equal(started.body.amount, 50000);
});

test('switching: no top-up during a running Pro plan; Pay as you go can buy Pro and keeps its credit', async () => {
  const busy = shop(pro);
  const refused = await invoke(busy.payment.checkout, { body: { plan: 'payg_100' } });
  assert.equal(refused.statusCode, 409);
  assert.equal(refused.body.code, 'MONTHLY_PLAN_ACTIVE');
  assert.match(refused.body.error, /Pro plan is active until 2026-12-31/u);
  // After Pro ends, a top-up is fine.
  const ended = shop({ ...pro, subscriptionExpiresAt: '2026-12-01T00:00:00.000Z' });
  assert.deepEqual(await ended.pay('payg_100', 1), { duplicate: false, topUp: true });
  assert.equal(ended.db.read('users/owner').plan, PAYG_PLAN);

  const env = shop();
  await env.pay('payg_500', 1);
  const status = await invoke(env.payment.status, {});
  assert.equal(status.body.activePayg, true);
  assert.equal(status.body.canPurchasePro, true);
  assert.equal(status.body.canPurchaseProMax, true);
  assert.equal(status.body.canTopUp, true);
  assert.equal(status.body.daysLeft, 0);
  assert.deepEqual(await env.pay('pro', 2), { duplicate: false });
  const account = env.db.read('users/owner');
  assert.equal(account.plan, 'Pro');
  assert.equal(account.subscriptionExpiresAt, '2027-01-06T12:00:00.000Z');
  assert.equal(env.db.read('account_credits/owner').balance, 50000, 'unused credit stays for later');
  const later = await invoke(env.payment.status, {});
  assert.equal(later.body.canTopUp, false);
  // The paid-terms history check reads every order, the top-up included: it must
  // skip the top-up and still recover Pro's terms from the Pro receipt.
  env.db.remove('account_request_contracts/owner');
  const resolved = await env.db.runTransaction(tx => resolveRequestContracts(tx, env.db, 'owner', account, { recoverHistorical: true }));
  assert.equal(resolved.contracts.plans.pro.limit, 500);
  assert.equal(PRO_PURCHASE.amount, 50000);
});

test('a second top-up adds to the balance and resets the 20% mark', async () => {
  const env = shop(free, { 'account_credits/owner': { userId: 'owner', balance: 1500, lastTopUpBalance: 10000, topUps: 1, toppedUpTotal: 10000, spentTotal: 8500, monthlyCap: 20000 } });
  await env.pay('payg_100', 1);
  const credits = env.db.read('account_credits/owner');
  assert.equal(credits.balance, 11500);
  assert.equal(credits.lastTopUpBalance, 11500);
  assert.equal(credits.topUps, 2);
  assert.equal(credits.monthlyCap, 20000, 'the cap is kept');
});

test('budget, warnings and estimate arithmetic', () => {
  assert.deepEqual(paygBudget(readCredits({ balance: 103 }), 0), { affordable: 20, capRemaining: null, products: 20, limitedBy: null });
  assert.deepEqual(paygBudget(readCredits({ balance: 1000, monthlyCap: 60 }), 10), { affordable: 200, capRemaining: 2, products: 2, limitedBy: null });
  assert.equal(paygBudget(readCredits({ balance: 1000, monthlyCap: 60 }), 12).limitedBy, 'cap');
  assert.equal(paygBudget(readCredits({ balance: 4 }), 0).limitedBy, 'balance');
  const c = readCredits({ balance: 0, lastTopUpBalance: 100 });
  assert.equal(balanceWarning(60, 25, c), null);
  assert.equal(balanceWarning(25, 20, c), 20);
  assert.equal(balanceWarning(20, 15, c), null, 'only when crossing');
  assert.equal(balanceWarning(15, 0, c), 0);
  assert.equal(balanceWarning(0, 0, c), null);
  assert.throws(() => readCredits({ balance: -5 }), error => error.code === 'BALANCE_UNAVAILABLE');
  assert.throws(() => readCredits({ balance: 1.5 }));
  assert.equal(monthEstimate(1000, new Date('2026-12-16T12:00:00.000Z')), 2000, 'half of December gone');
  assert.match(balanceMessage(0, 3).body, /HTTP 402/u);
  assert.match(balanceMessage(20, 2000).title, /20%/u);
});

// ── Part 2: the real app against Postgres ───────────────────────────────────
const url = process.env.TEST_DATABASE_URL;
const skip = url ? false : 'TEST_DATABASE_URL not set';
// 4 Grocery products with 2 variants each: 8 variants, 40 centavos for an app's first read.
const PRODUCTS = Array.from({ length: 4 }, (_, i) => ({ id: `payg-p${i}`, data: { name: `PAYG Product ${i}`, segment: 'Grocery',
  category: 'Snacks', status: 'active', price: 10, stock: 5, variants: [{ sku: `PG-${i}-A`, size: 'Small', stock: 1 }, { sku: `PG-${i}-B`, size: 'Large', stock: 2 }] } }));
let base, server, db, sql;
const accounts = {};
test.before(async () => {
  if (!url) return;
  Object.assign(process.env, {
    SUPABASE_DB_URL: url, PORT: '0', SUPABASE_URL: 'http://127.0.0.1:9', SUPABASE_PUBLISHABLE_KEY: 'test', SUPABASE_SECRET_KEY: 'test',
    PAYMONGO_MODE: 'test', PAYMONGO_SECRET_KEY: 'sk_test_payg', PAYMONGO_WEBHOOK_SECRET: 'whsk_payg',
    PAYMENT_CHECKOUT_INITIATION_HOLD: 'true', DATA_PROJECT_ID: 'inventaapi-staging',
  });
  const { getDataStore } = await import('../../database/data-store.js');
  const { issueCredential } = await import('../../services/api-key-security.js');
  const { default: pg } = await import('pg');
  db = getDataStore();
  sql = new pg.Client({ connectionString: url });
  await sql.connect();
  await sql.query(`truncate public.products, public.users, public.api_keys, public.account_request_contracts, public.account_credits,
    public.account_paid_monthly_usage, public.account_paid_monthly_delivered, public.account_api_usage,
    public.api_key_consumers, public.api_telemetry, public.api_usage_daily, public.audit_logs, public.notifications`);
  for (const p of PRODUCTS) await db.collection('products').doc(p.id).set(p.data);
  const make = async (name, credits) => {
    const uid = `payg-${name}`;
    await db.collection('users').doc(uid).set({ uid, email: `${uid}@payg.test`, role: 'Developer', plan: PAYG_PLAN, apiRequestLimit: null,
      subscription_status: 'active', businessSegment: 'Grocery', selectedSegment: 'Grocery', emailVerified: true });
    await db.collection('account_credits').doc(uid).set({ userId: uid, topUps: 1, toppedUpTotal: credits.balance, spentTotal: 0,
      lastTopUpBalance: credits.balance, ...credits });
    const issued = issueCredential();
    await db.collection('api_keys').doc(issued.id).set({ ...issued.stored, userId: uid, status: 'active', name: `PAYG ${name}`,
      linkedProductIds: PRODUCTS.map(p => p.id) });
    accounts[name] = { uid, credential: issued.credential };
  };
  await make('small', { balance: 100 });
  await make('capped', { balance: 100000, monthlyCap: 60 });
  await make('busy', { balance: 100000 });
  const { default: app } = await import('../../server.js');
  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  if (!url) return;
  server?.close();
  await sql?.end();
  await db?.terminate?.();
});

let seq = 0;
async function catalog(name, app) {
  const response = await fetch(`${base}/daas/v1/catalog?r=${seq += 1}`, { headers: { 'x-api-key': accounts[name].credential, origin: `https://${app}.payg.test` } });
  const body = await response.json();
  return { status: response.status, body, headers: response.headers,
    variants: (body.products || []).reduce((sum, p) => sum + (p.variants?.length || 1), 0) };
}
const balance = async name => (await db.collection('account_credits').doc(accounts[name].uid).get()).data().balance;

test('each new variant costs 5 centavos; repeats are free; the last centavos buy a partial page; then 402', { skip }, async () => {
  const first = await catalog('small', 'a');
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.variants, 8);
  assert.equal(await balance('small'), 60, '100 - 8 × 5');
  assert.equal(first.headers.get('x-ratelimit-remaining'), '12', '60 centavos buy 12 more products');

  const again = await catalog('small', 'a');
  assert.equal(again.variants, 8, 'the same app gets them again');
  assert.equal(await balance('small'), 60, 'free this month');

  assert.equal((await catalog('small', 'b')).variants, 8);
  assert.equal(await balance('small'), 20);
  const partial = await catalog('small', 'c');
  assert.equal(partial.status, 200);
  assert.equal(partial.variants, 4, 'only what 20 centavos pay for');
  assert.equal(await balance('small'), 0);

  const empty = await catalog('small', 'd');
  assert.equal(empty.status, 402);
  assert.equal(empty.body.success, false);
  assert.equal(empty.body.code, 'PAYG_BALANCE_EMPTY');
  assert.match(empty.body.message, /Top up in Plan & Billing/u);
  assert.equal(await balance('small'), 0, 'never below zero');

  const used = (await db.collection('account_paid_monthly_usage').doc(`${accounts.small.uid}_${NOW_MONTH()}_payg`).get()).data();
  assert.equal(used.used, 20, '8 + 8 + 4 products charged this month');
  const credits = (await db.collection('account_credits').doc(accounts.small.uid).get()).data();
  assert.equal(credits.spentTotal, 100);
});
const NOW_MONTH = () => new Date().toISOString().slice(0, 7);

test('low-balance emails go out at 20% of the last top-up and at zero, once each', { skip }, async () => {
  // The small account above crossed both marks; the notifier writes one notification each.
  for (let i = 0; i < 20; i++) {
    const rows = (await db.collection('notifications').where('userId', '==', accounts.small.uid).get()).docs.map(doc => doc.data());
    if (rows.filter(row => row.type === 'balance_warning').length >= 2) break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const rows = (await db.collection('notifications').where('userId', '==', accounts.small.uid).get()).docs.map(doc => doc.data())
    .filter(row => row.type === 'balance_warning');
  assert.deepEqual(rows.map(row => row.meta.level).sort(), [0, 20]);
  assert.ok(rows.some(row => /20%/u.test(row.title)));
  assert.ok(rows.some(row => /used up/u.test(row.title)));
});

test('the monthly spending cap stops delivery with 429 and Retry-After, with balance left', { skip }, async () => {
  assert.equal((await catalog('capped', 'a')).variants, 8);
  const partial = await catalog('capped', 'b');
  assert.equal(partial.variants, 4, 'a 60-centavo cap is 12 products');
  const capped = await catalog('capped', 'c');
  assert.equal(capped.status, 429);
  assert.equal(capped.body.code, 'PAYG_SPENDING_CAP_REACHED');
  assert.ok(Number(capped.headers.get('retry-after')) > 0);
  assert.equal(await balance('capped'), 100000 - 60);
});

test('concurrent requests are charged exactly once each', { skip }, async () => {
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => catalog('busy', `parallel${i}`)));
  assert.ok(results.every(result => result.status === 200));
  assert.equal(results.reduce((sum, result) => sum + result.variants, 0), 64);
  assert.equal(await balance('busy'), 100000 - 64 * 5);
});

test('the balance endpoint: balance, month, estimate, cap; the cap can be set and removed', { skip }, async () => {
  const handlers = createPaygHandlers({ getDb: () => db, verifyIdToken: async token => ({ uid: token }) });
  const call = (handler, uid, body) => invoke(handler, { token: uid, body });
  const summary = await call(handlers.get, accounts.busy.uid);
  assert.equal(summary.statusCode, 200);
  assert.equal(summary.body.active, true);
  assert.equal(summary.body.balanceCentavos, 100000 - 320);
  assert.equal(summary.body.month.products, 64);
  assert.equal(summary.body.month.spentCentavos, 320);
  assert.ok(summary.body.month.estimatedCentavos >= 320);
  assert.equal(summary.body.productsAvailable, Math.floor((100000 - 320) / 5));
  assert.equal(summary.body.pricing.pricePerThousandCentavos, 5000);

  for (const monthlyCapCentavos of [0, -1, 1.5, '500', 100000001]) {
    assert.equal((await call(handlers.setCap, accounts.busy.uid, { monthlyCapCentavos })).statusCode, 400, String(monthlyCapCentavos));
  }
  assert.equal((await call(handlers.setCap, accounts.busy.uid, {})).statusCode, 400);
  const set = await call(handlers.setCap, accounts.busy.uid, { monthlyCapCentavos: 320 });
  assert.equal(set.statusCode, 200);
  assert.equal(set.body.monthlyCapCentavos, 320);
  assert.equal(set.body.limitedBy, 'cap');
  assert.equal((await catalog('busy', 'after-cap')).status, 429);
  const removed = await call(handlers.setCap, accounts.busy.uid, { monthlyCapCentavos: null });
  assert.equal(removed.body.monthlyCapCentavos, null);
  assert.equal((await catalog('busy', 'after-cap')).status, 200);
  const unsigned = await invoke(handlers.get, { token: null });
  assert.equal(unsigned.statusCode, 401);
});

// An unpaid checkout for another plan (here a Pro checkout left open) is closed at
// PayMongo and replaced, instead of blocking the top-up with "requires support review".
test('an abandoned unpaid Pro checkout is closed and replaced by the top-up', async () => {
  const env = shop();
  const started = await invoke(env.payment.checkout, { body: { plan: 'pro' } });
  assert.equal(started.statusCode, 200, JSON.stringify(started.body));
  assert.equal(env.db.read(`payment_orders/${ORDER}`).state, 'pending');

  const expired = [], created = [];
  const next = createPaymentHandlers({ getDb: () => env.db, verifyIdToken: async () => ({ uid: 'owner' }), getConfig: () => config,
    clock: () => NOW, newOrderId: () => 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    expireSession: async ({ order }) => { expired.push(order.planId ?? 'pro'); return { sessionId: order.sessionId, status: 'expired', unpaid: true }; },
    createSession: async ({ order }) => { created.push(order.intent ?? order.planId);
      return { sessionId: 'cs_dddd', paymentIntentId: 'pi_dddd', checkoutUrl: 'https://checkout.paymongo.com/topup' }; } });
  const topUp = await invoke(next.checkout, { body: { plan: 'payg_100' } });
  assert.equal(topUp.statusCode, 200, JSON.stringify(topUp.body));
  assert.equal(topUp.body.amount, 10000);
  assert.deepEqual(expired, ['pro'], 'the old Pro checkout was closed at PayMongo first');
  assert.deepEqual(created, ['payg_100']);
  assert.equal(env.db.read(`payment_orders/${ORDER}`).state, 'superseded');
  assert.equal(env.db.read('payment_checkout_locks/owner').orderId, 'dddddddd-dddd-4ddd-8ddd-dddddddddddd');
  // Paying the new checkout credits the balance.
  assert.deepEqual(await fulfillPayment(env.db, { mode: 'test', eventId: 'evt_dddd', sessionId: 'cs_dddd', paymentIntentId: 'pi_dddd',
    paymentId: 'pay_dddd', amount: 10000, currency: 'PHP' }, NOW), { duplicate: false, topUp: true });
  assert.equal(env.db.read('account_credits/owner').balance, 10000);
});

test('a checkout that PayMongo cannot confirm as closed and unpaid is never replaced', async () => {
  const env = shop();
  await invoke(env.payment.checkout, { body: { plan: 'pro' } });
  const next = createPaymentHandlers({ getDb: () => env.db, verifyIdToken: async () => ({ uid: 'owner' }), getConfig: () => config,
    clock: () => NOW, newOrderId: () => 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    expireSession: async ({ order }) => ({ sessionId: order.sessionId, status: 'paid', unpaid: false }),
    createSession: async () => { throw new Error('must not create'); } });
  const topUp = await invoke(next.checkout, { body: { plan: 'payg_100' } });
  assert.ok(topUp.statusCode >= 400);
  assert.equal(topUp.body.code, 'CHECKOUT_REVIEW');
  assert.notEqual(env.db.read(`payment_orders/${ORDER}`).state, 'superseded');
});

// PayMongo refusing the site's own key (HTTP 401) is a setup fault: the customer is
// told payments are unavailable, and the old checkout is kept, not replaced.
test('PayMongo rejecting the API key reads as "payments unavailable", not a checkout problem', async () => {
  const env = shop();
  await invoke(env.payment.checkout, { body: { plan: 'pro' } });
  const logged = [];
  const next = createPaymentHandlers({ getDb: () => env.db, verifyIdToken: async () => ({ uid: 'owner' }), getConfig: () => config,
    clock: () => NOW, newOrderId: () => 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', report: entry => logged.push(entry),
    expireSession: async () => { const error = new PaymentError(503, 'CHECKOUT_PROVIDER_READ', 'x'); error.providerStatus = 401; throw error; },
    createSession: async () => { throw new Error('must not create'); } });
  const topUp = await invoke(next.checkout, { body: { plan: 'payg_100' } });
  assert.equal(topUp.statusCode, 503);
  assert.equal(topUp.body.code, 'PAYMENT_PROVIDER_AUTH');
  assert.match(topUp.body.error, /temporarily unavailable/);
  assert.notEqual(env.db.read(`payment_orders/${ORDER}`).state, 'superseded');
  assert.ok(logged.some(entry => entry.providerStatus === 401 && entry.reason === 'CHECKOUT_PROVIDER_READ'), 'the support log names the 401');
});

// Checkouts left open under old prices (Pro at ₱1,499, the ₱5 live test price) no
// longer match the catalog. They used to block every new purchase with "requires
// support review"; now PayMongo confirms them closed and unpaid, then they are replaced.
test('an old-price unpaid checkout no longer blocks a top-up or a Pro purchase', async () => {
  const OLD = 'dc667eb6-4198-45a5-87a9-7259ea1956c4';
  const old = { id: OLD, mode: 'test', plan: 'Pro', planId: 'pro', state: 'pending', amount: 149900, currency: 'PHP', userId: 'owner',
    durationDays: 30, apiRequestLimit: 5000,
    sessionId: 'cs_old', paymentIntentId: 'pi_old', createdAt: '2026-10-13T06:14:52.406Z',
    providerRequestBody: JSON.stringify({ data: { attributes: { payment_method_types: ['qrph'] } } }) };
  for (const plan of ['payg_100', 'pro']) {
    const env = shop(free, { [`payment_orders/${OLD}`]: old, 'payment_checkout_locks/owner': { orderId: OLD, sessionId: 'cs_old', mode: 'test' },
      'payment_sessions/test_cs_old': { mode: 'test', userId: 'owner', orderId: OLD, sessionId: 'cs_old' } });
    const expired = [];
    const next = createPaymentHandlers({ getDb: () => env.db, verifyIdToken: async () => ({ uid: 'owner' }), getConfig: () => config,
      clock: () => NOW, newOrderId: () => 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      expireSession: async ({ order }) => { expired.push(order.id); return { sessionId: order.sessionId, status: 'expired', unpaid: true }; },
      createSession: async () => ({ sessionId: 'cs_dddd', paymentIntentId: 'pi_dddd', checkoutUrl: 'https://checkout.paymongo.com/new' }) });
    const result = await invoke(next.checkout, { body: { plan } });
    assert.equal(result.statusCode, 200, `${plan}: ${JSON.stringify(result.body)}`);
    assert.deepEqual(expired, [OLD], plan);
    assert.equal(env.db.read(`payment_orders/${OLD}`).state, 'superseded');
  }
  // Unknown terms still need support review, before PayMongo is contacted.
  for (const patch of [{ amount: 1 }, { durationDays: 31 }, { apiRequestLimit: 1 }, { currency: 'USD' }]) {
    const env = shop(free, { [`payment_orders/${OLD}`]: { ...old, ...patch }, 'payment_checkout_locks/owner': { orderId: OLD },
      'payment_sessions/test_cs_old': { mode: 'test', userId: 'owner', orderId: OLD, sessionId: 'cs_old' } });
    const refused = await invoke(env.payment.checkout, { body: { plan: 'payg_100' } });
    assert.equal(refused.body.code, 'CHECKOUT_REVIEW', JSON.stringify(patch));
  }
  // A paid one is never replaced.
  const env = shop(free, { [`payment_orders/${OLD}`]: { ...old, paymentId: 'pay_old' }, 'payment_checkout_locks/owner': { orderId: OLD },
    'payment_sessions/test_cs_old': { mode: 'test', userId: 'owner', orderId: OLD, sessionId: 'cs_old' } });
  const refused = await invoke(env.payment.checkout, { body: { plan: 'payg_100' } });
  assert.equal(refused.body.code, 'CHECKOUT_REVIEW');
});
