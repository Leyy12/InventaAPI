// Pay as you go: prepaid credit in centavos, one document per account in
// `account_credits`. Top-ups add to it (payment-webhook.js), the catalog deducts
// 5 centavos for each product variant it sends (paid-monthly-quota.js), and the
// customer can set a monthly spending cap. Products used this month are counted
// in `account_paid_monthly_usage` under the bucket "payg", like Pro and Pro Max.
import { ApiSecurityError } from './api-key-security.js';
import {
  PAYG_CENTAVOS_PER_PRODUCT, PAYG_PRICE_PER_THOUSAND_CENTAVOS, PAYG_TOP_UP_CENTAVOS, PAYG_LOW_BALANCE_PERCENT,
  PAYG_MAX_CAP_CENTAVOS, PAYG_MIN_TOP_UP_CENTAVOS,
} from '../functions/entitlement-limits.mjs';

export const CREDITS_COLLECTION = 'account_credits';
export const PAYG_BUCKET = 'payg';

const nonNegative = value => Number.isSafeInteger(value) && value >= 0;
const unavailable = () => new ApiSecurityError(503, 'BALANCE_UNAVAILABLE', 'Unable to verify the Pay-as-you-go balance.');

// A missing document is an empty balance. Anything malformed fails closed.
export function readCredits(stored) {
  if (stored === undefined || stored === null) {
    return { balance: 0, lastTopUpBalance: 0, topUps: 0, toppedUpTotal: 0, spentTotal: 0, monthlyCap: null };
  }
  const credits = {
    balance: stored.balance, lastTopUpBalance: stored.lastTopUpBalance ?? 0, topUps: stored.topUps ?? 0,
    toppedUpTotal: stored.toppedUpTotal ?? 0, spentTotal: stored.spentTotal ?? 0, monthlyCap: stored.monthlyCap ?? null,
  };
  if (![credits.balance, credits.lastTopUpBalance, credits.topUps, credits.toppedUpTotal, credits.spentTotal].every(nonNegative)
    || !(credits.monthlyCap === null || nonNegative(credits.monthlyCap))) throw unavailable();
  return credits;
}

export const productsCost = products => products * PAYG_CENTAVOS_PER_PRODUCT;

// How many more products the account can receive this month: what the balance
// pays for, and no more than the spending cap leaves.
export function paygBudget(credits, usedThisMonth) {
  const affordable = Math.floor(credits.balance / PAYG_CENTAVOS_PER_PRODUCT);
  const capProducts = credits.monthlyCap === null ? null : Math.floor(credits.monthlyCap / PAYG_CENTAVOS_PER_PRODUCT);
  const capRemaining = capProducts === null ? null : Math.max(0, capProducts - usedThisMonth);
  return { affordable, capRemaining, products: capRemaining === null ? affordable : Math.min(affordable, capRemaining),
    limitedBy: affordable === 0 ? 'balance' : capRemaining === 0 ? 'cap' : null };
}

// The usage shape the catalog, headers and dashboard read (as for Pro, but the
// "limit" is what has been used plus what the balance and cap still allow).
export function paygUsage(window, used, credits, resetsAt) {
  const budget = paygBudget(credits, used);
  return { window, used, limit: used + budget.products, remaining: budget.products, resetsAt,
    period: 'payg', unit: 'products', scope: 'account', bucket: PAYG_BUCKET, plan: 'payg',
    balanceCentavos: credits.balance, spentCentavos: productsCost(used), monthlyCapCentavos: credits.monthlyCap,
    limitedBy: budget.limitedBy };
}

// Which low-balance email (if any) a deduction from `before` to `after` crosses.
// 20%: of the balance right after the last top-up. 0: nothing left for one product.
export function balanceWarning(before, after, credits) {
  if (before >= PAYG_CENTAVOS_PER_PRODUCT && after < PAYG_CENTAVOS_PER_PRODUCT) return 0;
  const threshold = Math.floor(credits.lastTopUpBalance * PAYG_LOW_BALANCE_PERCENT / 100);
  if (credits.lastTopUpBalance > 0 && before > threshold && after <= threshold) return PAYG_LOW_BALANCE_PERCENT;
  return null;
}

export const pesos = centavos => `₱${(centavos / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function balanceMessage(level, balance) {
  return level === 0
    ? { title: 'Pay-as-you-go balance used up',
      body: `Your Pay-as-you-go balance has run out (${pesos(balance)} left). Product API requests are refused with HTTP 402 until you top up in Plan & Billing.` }
    : { title: `Your balance is down to ${PAYG_LOW_BALANCE_PERCENT}%`,
      body: `Your Pay-as-you-go balance is ${pesos(balance)}, ${PAYG_LOW_BALANCE_PERCENT}% or less of your last top-up. When it runs out, Product API requests are refused until you top up in Plan & Billing.` };
}

// The 402 / 429 the catalog sends when nothing more can be delivered.
export function paygRefusal(usage) {
  if (usage.limitedBy === 'cap') {
    return new ApiSecurityError(429, 'PAYG_SPENDING_CAP_REACHED',
      `This month's spending cap of ${pesos(usage.monthlyCapCentavos)} is reached. Raise or remove it in Plan & Billing, or wait until it resets on the 1st of next month (UTC).`,
      { quota: usage });
  }
  return new ApiSecurityError(402, 'PAYG_BALANCE_EMPTY',
    `Your Pay-as-you-go balance (${pesos(usage.balanceCentavos)}) is too low for another product (${pesos(PAYG_CENTAVOS_PER_PRODUCT)} each). Top up in Plan & Billing to continue.`,
    { quota: usage });
}

// Called by the webhook inside its transaction: adds a verified top-up.
export function creditTopUp(credits, amount, now) {
  if (!PAYG_TOP_UP_CENTAVOS.includes(amount)) throw unavailable();
  const balance = credits.balance + amount;
  return { ...credits, balance, lastTopUpBalance: balance, topUps: credits.topUps + 1,
    toppedUpTotal: credits.toppedUpTotal + amount, lastTopUpAt: now.toISOString(), updatedAt: now.toISOString() };
}

// Estimated monthly cost: this month's spending so far, spread over the whole month.
export function monthEstimate(spent, now) {
  const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
  const elapsed = Math.max(now.getTime() - start, 3600000); // at least an hour, so day one isn't wild
  return Math.round(spent * (end - start) / elapsed);
}

export const PAYG_PRICING = Object.freeze({
  centavosPerProduct: PAYG_CENTAVOS_PER_PRODUCT, pricePerThousandCentavos: PAYG_PRICE_PER_THOUSAND_CENTAVOS,
  topUpCentavos: PAYG_TOP_UP_CENTAVOS, minimumTopUpCentavos: PAYG_MIN_TOP_UP_CENTAVOS,
  lowBalancePercent: PAYG_LOW_BALANCE_PERCENT, maxCapCentavos: PAYG_MAX_CAP_CENTAVOS,
});

// GET /api/v1/payg: balance, this month's products and cost, estimated monthly
// cost, spending cap and the price list. PUT /api/v1/payg/cap { monthlyCapCentavos }
// sets the cap (null removes it). Both for the signed-in account only.
export function createPaygHandlers({ getDb, verifyIdToken, clock = () => new Date(), log = console }) {
  const signedIn = operation => async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const token = /^Bearer (\S+)$/u.exec(req.headers?.authorization || '')?.[1];
    if (!token) return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: 'Sign in first.' });
    let user;
    try { user = await verifyIdToken(token); }
    catch { return res.status(401).json({ success: false, code: 'AUTH_INVALID', error: 'Please sign in again.' }); }
    try { return await operation(req, res, user.uid, getDb()); }
    catch (error) {
      if (error instanceof ApiSecurityError && error.status < 500) return res.status(error.status).json({ success: false, code: error.code, error: error.message });
      log.warn?.('[PAYG] Unavailable:', error.message);
      return res.status(503).json({ success: false, code: 'UNAVAILABLE', error: 'Your balance is unavailable right now.' });
    }
  };

  const summary = async (db, uid, now) => {
    const { monthWindow, monthlyUsed, monthlyUsageId, MONTHLY_USAGE_COLLECTION } = await import('./paid-monthly-quota.js');
    const { window, resetsAt } = monthWindow(now);
    const [creditsDoc, usageDoc, userDoc] = await Promise.all([
      db.collection(CREDITS_COLLECTION).doc(uid).get(),
      db.collection(MONTHLY_USAGE_COLLECTION).doc(monthlyUsageId(uid, window, PAYG_BUCKET)).get(),
      db.collection('users').doc(uid).get()]);
    const credits = readCredits(creditsDoc.exists ? creditsDoc.data() : undefined);
    const used = monthlyUsed(usageDoc.exists ? usageDoc.data() : undefined, window);
    const usage = paygUsage(window, used, credits, resetsAt);
    const spent = productsCost(used);
    return { active: String(userDoc.data()?.plan || '').toLowerCase() === 'pay as you go',
      balanceCentavos: credits.balance, lastTopUpCentavos: credits.lastTopUpBalance, topUps: credits.topUps,
      toppedUpTotalCentavos: credits.toppedUpTotal, spentTotalCentavos: credits.spentTotal, lastTopUpAt: creditsDoc.data()?.lastTopUpAt ?? null,
      month: { window, resetsAt, products: used, spentCentavos: spent, estimatedCentavos: monthEstimate(spent, now) },
      monthlyCapCentavos: credits.monthlyCap, productsAvailable: usage.remaining, limitedBy: usage.limitedBy,
      lowBalance: credits.lastTopUpBalance > 0 && credits.balance <= Math.floor(credits.lastTopUpBalance * PAYG_LOW_BALANCE_PERCENT / 100),
      pricing: PAYG_PRICING };
  };

  return {
    get: signedIn(async (_req, res, uid, db) => res.json({ success: true, ...(await summary(db, uid, clock())) })),
    setCap: signedIn(async (req, res, uid, db) => {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const cap = body.monthlyCapCentavos;
      if (!Object.hasOwn(body, 'monthlyCapCentavos') || !(cap === null || Number.isSafeInteger(cap) && cap >= PAYG_CENTAVOS_PER_PRODUCT && cap <= PAYG_MAX_CAP_CENTAVOS)) {
        return res.status(400).json({ success: false, code: 'INVALID_CAP',
          error: `monthlyCapCentavos must be null (no cap) or a whole number of centavos from ${PAYG_CENTAVOS_PER_PRODUCT} to ${PAYG_MAX_CAP_CENTAVOS}.` });
      }
      const ref = db.collection(CREDITS_COLLECTION).doc(uid);
      await db.runTransaction(async tx => {
        const doc = await tx.get(ref);
        const credits = readCredits(doc.exists ? doc.data() : undefined);
        tx.set(ref, { ...(doc.exists ? doc.data() : {}), userId: uid, ...credits, monthlyCap: cap, updatedAt: clock().toISOString() });
      });
      return res.json({ success: true, ...(await summary(db, uid, clock())) });
    }),
  };
}
