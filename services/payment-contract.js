import { PRO_DAILY_REQUEST_LIMIT, PAYG_TOP_UP_CENTAVOS } from '../functions/entitlement-limits.mjs';
import { validDocumentId } from './api-key-security.js';
import { accountBlocked, evaluateEntitlement, dateMillis, planKind, PAYG_PLAN } from '../functions/subscription-lifecycle.mjs';
import { validOrderRequestAllowance } from '../functions/request-limit-policy.mjs';

// Price (centavos)/quota/duration; each paid term spans 30 UTC calendar days.
// Pro ₱500 and Pro Max ₱1,300 per month (until 2026-10-24: ₱1,499 and ₱4,999).
export const PRO_PURCHASE = Object.freeze({ planId: 'pro', plan: 'Pro', amount: 50000,
  currency: 'PHP', durationDays: 30, apiRequestLimit: PRO_DAILY_REQUEST_LIMIT });
export const PRO_MAX_PURCHASE = Object.freeze({ planId: 'pro_max', plan: 'Pro Max', amount: 130000,
  currency: 'PHP', durationDays: 30, apiRequestLimit: null });
// Pay-as-you-go top-ups (₱100, ₱500, ₱1,000): one-time credit, no duration. All
// share planId 'payg'; `intent` (payg_100 …) names the pack and `credit` is what
// the balance receives, in centavos.
const paygTopUp = amount => Object.freeze({ planId: 'payg', intent: `payg_${amount / 100}`, plan: PAYG_PLAN,
  amount, currency: 'PHP', durationDays: null, apiRequestLimit: null, credit: amount });
export const PAYG_TOP_UPS = Object.freeze(Object.fromEntries(PAYG_TOP_UP_CENTAVOS.map(amount => [`payg_${amount / 100}`, paygTopUp(amount)])));
export const PURCHASE_CATALOG = Object.freeze({ pro: PRO_PURCHASE, pro_max: PRO_MAX_PURCHASE, ...PAYG_TOP_UPS });
export const purchaseForIntent = planId => typeof planId === 'string' && Object.hasOwn(PURCHASE_CATALOG, planId)
  ? PURCHASE_CATALOG[planId] : null;
export const isTopUp = purchase => purchase?.planId === 'payg';
export const GLOBAL_LIVE_TEST_AMOUNT = 500;
export const GLOBAL_LIVE_TEST_PROFILE = 'global_live_test_v1';

// Operator-only, opt-in Live billing. Never accepts an arbitrary discount.
export function globalTestBillingConfiguration({ mode, globalTestBilling, globalTestAmountCentavos }) {
  requirePayment(globalTestBilling === undefined || ['true', 'false'].includes(globalTestBilling),
    'PAYMENT_CONFIG', 'Invalid temporary billing configuration.', 503);
  requirePayment(globalTestAmountCentavos === undefined || globalTestAmountCentavos === '500',
    'PAYMENT_CONFIG', 'Temporary billing amount must be exactly 500 centavos.', 503);
  const enabled = globalTestBilling === 'true';
  requirePayment(!enabled || mode === 'live' && globalTestAmountCentavos === '500',
    'PAYMENT_CONFIG', 'Temporary billing requires Live mode and an explicit 500-centavo amount.', 503);
  return enabled;
}

export function settlementForPurchase(purchase, config) {
  if (config.globalTestBilling !== true) return { ...purchase };
  requirePayment(config.mode === 'live', 'PAYMENT_CONFIG', 'Temporary billing requires Live mode.', 503);
  return { ...purchase, listAmount: purchase.amount, amount: GLOBAL_LIVE_TEST_AMOUNT,
    billingProfile: GLOBAL_LIVE_TEST_PROFILE };
}
export const PAYMENT_COLLECTIONS = Object.freeze({ orders: 'payment_orders', locks: 'payment_checkout_locks',
  sessions: 'payment_sessions', events: 'payment_events', payments: 'transactions' });

export class PaymentError extends Error {
  constructor(status, code, message) { super(message); Object.assign(this, { status, code }); }
}
export function requirePayment(condition, code, message = 'Payment verification failed.', status = 409) {
  if (!condition) throw new PaymentError(status, code, message);
}
export function paymentError(res, error) {
  return res.status(error instanceof PaymentError ? error.status : 503).json({
    error: error instanceof PaymentError ? error.message : 'Payment service unavailable. Please try again later.',
    code: error instanceof PaymentError ? error.code : 'PAYMENT_UNAVAILABLE',
  });
}
export const providerId = (id, prefix) => typeof id === 'string' && new RegExp(`^${prefix}_[A-Za-z0-9]{1,128}$`, 'u').test(id);
export const orderIdValid = id => typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(id);
export const modeKey = (mode, id) => `${mode}_${id}`;
export const refFor = (db, name, id) => db.collection(PAYMENT_COLLECTIONS[name]).doc(id);
export const matchesPurchase = order => {
  const purchase = purchaseForIntent(order?.planId === 'payg' ? order.intent : order?.planId ?? (order?.plan === 'Pro' ? 'pro' : null));
  // Pre-catalog Pro orders lacked planId; only those exact historical terms
  // retain their original fulfillment contract. Pro Max always requires its ID.
  return !!purchase && validOrderRequestAllowance(order) && (order.planId === purchase.planId || purchase.planId === 'pro' && order.planId === undefined)
    && Object.entries(purchase).every(([key, value]) => ['planId', 'amount'].includes(key) || order[key] === value
      // Exact historical server-saved Pro quota snapshot; never grants old access.
      || key === 'apiRequestLimit' && purchase.planId === 'pro' && order[key] === 5000)
    && (order.billingProfile === undefined && order.listAmount === undefined && order.amount === purchase.amount
      || order.billingProfile === GLOBAL_LIVE_TEST_PROFILE && order.mode === 'live'
        && order.planId === purchase.planId && order.listAmount === purchase.amount && order.amount === GLOBAL_LIVE_TEST_AMOUNT);
};

// Price lists customers could check out under before (Pro at ₱1,499 and at ₱500;
// Pro Max at ₱1,300; all 30 days), with the request limits those orders saved.
const PAST_OFFERS = Object.freeze([
  { planId: 'pro', plan: 'Pro', listAmounts: [149900, 50000], apiRequestLimits: [500, 5000] },
  { planId: 'pro_max', plan: 'Pro Max', listAmounts: [130000], apiRequestLimits: [null] },
]);
const pastOffer = order => PAST_OFFERS.some(offer => (order.planId ?? (order.plan === 'Pro' ? 'pro' : null)) === offer.planId
  && order.plan === offer.plan && order.currency === 'PHP' && order.durationDays === 30
  && offer.apiRequestLimits.includes(order.apiRequestLimit ?? null)
  && (order.billingProfile === undefined && order.listAmount === undefined && offer.listAmounts.includes(order.amount)
    || order.billingProfile === GLOBAL_LIVE_TEST_PROFILE && order.mode === 'live' && order.amount === GLOBAL_LIVE_TEST_AMOUNT
      && offer.listAmounts.includes(order.listAmount)));

// An unpaid checkout that may be closed at PayMongo and replaced: one under current
// terms, or one saved under a past price list exactly. Old-price checkouts can never
// be fulfilled or reused; anything else (unknown terms) still needs support review.
// expirePaymongoCheckout still has PayMongo confirm the session is unpaid first.
export const retirableUnpaidCheckout = order => !!order && !order.paymentId && ['test', 'live'].includes(order.mode)
  && (matchesPurchase(order) || pastOffer(order));

export function paymentConfiguration({ mode, secretKey, webhookSecret, nodeEnv, dashboardUrl,
  globalTestBilling, globalTestAmountCentavos, dataProjectId, checkoutInitiationHold }) {
  const keyMode = /^sk_(test|live)_\S+$/u.exec(secretKey || '')?.[1];
  requirePayment(['test', 'live'].includes(mode) && keyMode === mode
    && typeof webhookSecret === 'string' && webhookSecret.trim().length > 0
    && !/REPLACE|PLACEHOLDER|YOUR_/iu.test(webhookSecret)
    && !/REPLACE|PLACEHOLDER|YOUR_/iu.test(secretKey), 'PAYMENT_CONFIG', 'Payment service is not configured.', 503);
  requirePayment(dataProjectId === undefined || ['inventaapi-db', 'inventaapi-staging'].includes(dataProjectId)
    && (dataProjectId !== 'inventaapi-db' || mode === 'live'),
  'PAYMENT_MODE_ISOLATION', 'Payment mode is not permitted for this database.', 503);
  requirePayment(checkoutInitiationHold === undefined || ['true', 'false'].includes(checkoutInitiationHold),
    'PAYMENT_CONFIG', 'Invalid checkout initiation control.', 503);
  // Webhooks need no redirect. Checkout passes its configured URL here so a
  // configuration error is rejected before creating/locking an order.
  if (dashboardUrl !== undefined) {
    let url;
    try { url = new URL(dashboardUrl); } catch { /* Fail closed below. */ }
    // Runtime production still requires a secure redirect, even with sandbox payments.
    requirePayment(url && !url.username && !url.password && (nodeEnv === 'production' || mode === 'live'
      ? url.protocol === 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      : ['http:', 'https:'].includes(url.protocol)), 'PAYMENT_CONFIG', 'Invalid payment redirect configuration.', 503);
  }
  const temporaryBilling = globalTestBillingConfiguration({ mode, globalTestBilling, globalTestAmountCentavos });
  return { mode, secretKey, webhookSecret, dashboardUrl, globalTestBilling: temporaryBilling,
    ...(dataProjectId === undefined ? {} : { dataProjectId }), checkoutInitiationHold: checkoutInitiationHold === 'true' };
}

export function authenticatedPayment({ getDb, verifyIdToken }, operation) {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const match = typeof req.headers.authorization === 'string' && /^Bearer ([^\s]+)$/u.exec(req.headers.authorization);
      requirePayment(match, 'UNAUTHENTICATED', 'A sign-in token is required.', 401);
      let actor;
      try { actor = await verifyIdToken(match[1], true); } catch { /* Uniform authentication failure. */ }
      requirePayment(validDocumentId(actor?.uid), 'UNAUTHENTICATED', 'Invalid or expired authentication.', 401);
      for (const claimed of [req.body?.userId, req.query?.userId]) {
        requirePayment(claimed === undefined || claimed === actor.uid, 'IDENTITY_MISMATCH', 'Account access denied.', 403);
      }
      return await operation(req, res, actor.uid, getDb());
    } catch (error) { return paymentError(res, error); }
  };
}

export function requireCustomer(account, uid) {
  requirePayment(!accountBlocked(account) && account.uid === uid && account.role === 'Developer', 'ACCOUNT_UNAVAILABLE', 'Customer account unavailable.', 403);
}

export function requirePurchasable(account, now, purchase = PRO_PURCHASE) {
  const kind = planKind(account.plan);
  if (isTopUp(purchase)) return requireTopUpAllowed(account, now);
  requirePayment(['free', 'pro', 'pro_max', 'payg'].includes(kind) && purchaseForIntent(purchase.planId)
    && !(kind === 'pro_max' && purchase.planId === 'pro'), 'PLAN_UNAVAILABLE', 'This account cannot purchase that plan.');
  requirePayment(account.subscriptionExpiresAt == null || Number.isFinite(dateMillis(account.subscriptionExpiresAt)),
    'ENTITLEMENT_UNAVAILABLE', 'Subscription needs review before purchase.', 409);
  requirePayment(!['pro', 'pro_max'].includes(kind)
    || dateMillis(account.subscriptionExpiresAt) <= now.getTime() || account.subscription_status === 'active',
  'ACTIVE_PRO', 'Unresolved subscription requires review.');
  try { evaluateEntitlement(account, now); }
  catch { requirePayment(false, 'ENTITLEMENT_UNAVAILABLE', 'Subscription needs review before purchase.', 409); }
}

// Top-ups: Free (with or without a Trial), Pay as you go, or a Pro / Pro Max plan
// that has ended. A running monthly plan keeps its own allowance; the customer
// switches when it ends (unused credit stays on the account either way).
export function requireTopUpAllowed(account, now) {
  const kind = planKind(account.plan);
  requirePayment(['free', 'payg', 'pro', 'pro_max'].includes(kind), 'PLAN_UNAVAILABLE', 'This account cannot top up.');
  let entitlement;
  try { entitlement = evaluateEntitlement(account, now); }
  catch { requirePayment(false, 'ENTITLEMENT_UNAVAILABLE', 'Subscription needs review before purchase.', 409); }
  requirePayment(!(['pro', 'pro_max'].includes(kind) && entitlement.activePro), 'MONTHLY_PLAN_ACTIVE',
    `Your ${entitlement.plan} plan is active until ${String(entitlement.expiresAt).slice(0, 10)}. You can switch to Pay as you go when it ends.`);
}
