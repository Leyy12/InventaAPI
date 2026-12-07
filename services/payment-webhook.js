import { createHmac, timingSafeEqual } from 'node:crypto';
import { accountBlocked, dateMillis, renewalPeriod, planKind, PAYG_PLAN } from '../functions/subscription-lifecycle.mjs';
import { CREDITS_COLLECTION, readCredits, creditTopUp } from './payg-credits.js';
import { purchaseRequestContracts } from '../functions/request-limit-policy.mjs';
import { resolveRequestContracts } from '../functions/request-contract-evidence.mjs';
import { requirePaymentProject, requirePaymentRuntime } from './payment-isolation.js';
import { legacyPaidRequestAllowance } from './legacy-payment-offer.js';
import { purchaseForIntent, providerId, orderIdValid, refFor, modeKey, matchesPurchase,
  requirePayment, paymentError, requireCustomer, requirePurchasable } from './payment-contract.js';

// Existing five-minute policy retained. PayMongo recommends a freshness check,
// but does not mandate this particular tolerance in its current documentation.
export const SIGNATURE_TOLERANCE_MS = 300000;
// Only the signature-verifying handler can supply legacy offer proof. Callers
// cannot smuggle it through a request field or the exported fulfillment helper.
const signedCheckoutOffers = new WeakMap();
export function verifyPaymentSignature(rawBody, header, config, now) {
  if (!(typeof rawBody === 'string' || Buffer.isBuffer(rawBody)) || !rawBody.length || typeof header !== 'string') return false;
  const parts = {};
  for (const part of header.split(',')) {
    const match = /^(t|te|li)=([^,]*)$/u.exec(part.trim());
    if (!match || Object.hasOwn(parts, match[1])) return false;
    parts[match[1]] = match[2];
  }
  const signature = parts[config.mode === 'live' ? 'li' : 'te'];
  if (!/^\d{1,12}$/u.test(parts.t || '') || !/^[a-f0-9]{64}$/iu.test(signature || '')
    || !Number.isFinite(now.getTime()) || Math.abs(now.getTime() - Number(parts.t) * 1000) > SIGNATURE_TOLERANCE_MS) return false;
  const expected = createHmac('sha256', config.webhookSecret).update(`${parts.t}.`).update(rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}

export function paymentFromEvent(event, mode) {
  const root = event?.data;
  requirePayment(root?.type === 'event' && providerId(root.id, 'evt'), 'INVALID_EVENT', undefined, 400);
  const eventAttrs = root.attributes;
  requirePayment(eventAttrs?.livemode === (mode === 'live'), 'MODE_MISMATCH');
  // Generic payment.paid does not prove this checkout's session binding.
  requirePayment(eventAttrs.type !== 'payment.paid', 'UNBOUND_PAYMENT_EVENT');
  if (eventAttrs.type !== 'checkout_session.payment.paid') return null;
  const session = eventAttrs.data;
  const attrs = session?.attributes;
  requirePayment(session?.type === 'checkout_session' && providerId(session.id, 'cs'), 'INVALID_SESSION');
  requirePayment(['active', 'expired'].includes(attrs?.status) && attrs.livemode === (mode === 'live'), 'INVALID_SESSION_STATE');
  requirePayment(Array.isArray(attrs.payments), 'MISSING_PAYMENTS');
  const paid = attrs.payments.filter(payment => payment?.attributes?.status === 'paid');
  requirePayment(paid.length === 1, 'AMBIGUOUS_PAYMENT');
  const payment = paid[0];
  const paymentAttrs = payment.attributes;
  const intent = attrs.payment_intent;
  requirePayment(payment.type === 'payment' && providerId(payment.id, 'pay') && providerId(intent?.id, 'pi')
    && intent.type === 'payment_intent' && paymentAttrs.payment_intent_id === intent.id, 'INVALID_PAYMENT_ID');
  requirePayment(paymentAttrs.livemode === (mode === 'live') && intent.attributes?.livemode === (mode === 'live'), 'MODE_MISMATCH');
  // QR Ph uses the same verified fulfillment path. Retain settlement of
  // historical GCash sessions; new sessions request QR Ph only.
  requirePayment(intent.attributes.status === 'succeeded' && ['qrph', 'gcash'].includes(paymentAttrs.source?.type)
    && paymentAttrs.disputed !== true && (paymentAttrs.refunds === undefined
      || (Array.isArray(paymentAttrs.refunds) && paymentAttrs.refunds.length === 0)), 'INVALID_PAYMENT_STATE');
  for (const source of [paymentAttrs, intent.attributes]) {
    requirePayment(Number.isSafeInteger(source.amount) && source.amount > 0 && source.currency === 'PHP', 'PURCHASE_MISMATCH');
  }
  requirePayment(Array.isArray(attrs.line_items) && attrs.line_items.length === 1
    && attrs.line_items[0]?.quantity === 1
    && [intent.attributes, attrs.line_items[0]].every(source => source.amount === paymentAttrs.amount
      && source.currency === paymentAttrs.currency), 'PURCHASE_MISMATCH');
  return { eventId: root.id, sessionId: session.id, paymentId: payment.id, paymentIntentId: intent.id,
    mode, amount: paymentAttrs.amount, currency: paymentAttrs.currency, paymentMethod: paymentAttrs.source.type,
    providerSessionStatus: attrs.status };
}

export async function fulfillPayment(db, payment, time) {
  const project = requirePaymentProject(db, payment.mode);
  requirePayment(project !== 'inventaapi-db' || signedCheckoutOffers.has(payment),
    'PAYMENT_VERIFICATION_REQUIRED', 'Production fulfillment requires verified provider evidence.', 503);
  return db.runTransaction(async tx => {
    const now = typeof time === 'function' ? time() : time;
    const binding = (await tx.get(refFor(db, 'sessions', modeKey(payment.mode, payment.sessionId)))).data();
    requirePayment(binding && orderIdValid(binding.orderId), 'UNBOUND_SESSION');
    const orderRef = refFor(db, 'orders', binding.orderId);
    const order = (await tx.get(orderRef)).data();
    requirePayment(order && order.id === binding.orderId && order.userId === binding.userId
      && binding.sessionId === payment.sessionId && binding.mode === payment.mode
      && order.sessionId === payment.sessionId && order.paymentIntentId === payment.paymentIntentId
      && order.mode === payment.mode && matchesPurchase(order)
      && payment.amount === order.amount && payment.currency === order.currency, 'ORDER_MISMATCH');
    requirePayment(['pending', 'processed', 'review_required', 'expiring', 'superseded'].includes(order.state), 'INVALID_ORDER_STATE');
    const eventRef = refFor(db, 'events', modeKey(payment.mode, payment.eventId));
    const paymentRef = refFor(db, 'payments', `paymongo_${modeKey(payment.mode, payment.paymentId)}`);
    const eventRecord = (await tx.get(eventRef)).data();
    const paymentRecord = (await tx.get(paymentRef)).data();
    const same = record => record?.orderId === order.id && record.userId === order.userId
      && record.paymentId === payment.paymentId && record.sessionId === payment.sessionId && record.mode === payment.mode;
    const evidence = { orderId: order.id, userId: order.userId, paymentId: payment.paymentId,
      sessionId: payment.sessionId, mode: payment.mode };
    if (eventRecord || paymentRecord || order.state === 'processed') {
      requirePayment((!eventRecord || same(eventRecord)) && same(paymentRecord)
        && paymentRecord.status === 'paid' && (order.state === 'processed'
          || order.state === 'review_required' && paymentRecord.entitlementGranted === false) && order.paymentId === payment.paymentId,
      'PAYMENT_ALREADY_CONSUMED');
      if (!eventRecord) tx.set(eventRef, { ...evidence, processedAt: order.processedAt });
      return { duplicate: true, ...(paymentRecord.entitlementGranted === false ? { reviewRequired: true } : {}) };
    }
    // Processed/reconciliation redelivery above does not depend on today's lock.
    // First-time settlement must still be this account's current checkout intent.
    const lock = (await tx.get(refFor(db, 'locks', order.userId))).data();
    const current = order.state === 'pending' && order.providerStatus !== 'expired' && !binding.supersededBy
      && !['superseded', 'expired'].includes(binding.state) && binding.providerStatus !== 'expired'
      && lock?.orderId === order.id && (lock.sessionId === undefined || lock.sessionId === payment.sessionId)
      && (lock.mode === undefined || lock.mode === payment.mode) && payment.providerSessionStatus !== 'expired';
    if (!current) {
      const processedAt = now.toISOString();
      // Preserve genuine verified settlement evidence once; no automatic grant,
      // no endless provider redeliveries, and no mutation of the current intent.
      tx.set(paymentRef, { ...evidence, status: 'paid', amount: order.amount, currency: order.currency,
        paymentMethod: payment.paymentMethod ?? 'gcash', paymentIntentId: payment.paymentIntentId,
        entitlementGranted: false, reviewReason: 'checkout_not_current', createdAt: processedAt });
      tx.set(eventRef, { ...evidence, processedAt, reviewRequired: true });
      tx.update(orderRef, { state: 'review_required', paymentId: payment.paymentId, processedAt,
        reviewReason: 'checkout_not_current', entitlementGranted: false });
      return { duplicate: false, reviewRequired: true };
    }
    // Read failures never fall back to processing; no metadata/email ownership.
    const userRef = db.collection('users').doc(order.userId);
    const account = (await tx.get(userRef)).data();
    // A verified charge racing deletion is retained once for operator resolution.
    if (account && accountBlocked(account)) {
      const processedAt = now.toISOString();
      tx.set(paymentRef, { ...evidence, status: 'paid', amount: order.amount, currency: order.currency,
        entitlementGranted: false, reviewReason: 'account_disabled', createdAt: processedAt });
      tx.set(eventRef, { ...evidence, processedAt, reviewRequired: true });
      tx.update(orderRef, { state: 'review_required', paymentId: payment.paymentId, processedAt,
        reviewReason: 'account_disabled', entitlementGranted: false });
      return { duplicate: false, reviewRequired: true };
    }
    requireCustomer(account, order.userId);
    requirePurchasable(account, now, { planId: order.planId ?? 'pro' });
    if (order.planId === 'payg') {
      // Pay-as-you-go top-up: add the credit and make the account Pay as you go.
      const creditsRef = db.collection(CREDITS_COLLECTION).doc(order.userId);
      const credits = readCredits((await tx.get(creditsRef)).data());
      const processedAt = now.toISOString();
      const topped = creditTopUp(credits, order.credit, now);
      tx.set(paymentRef, { ...evidence, userEmail: typeof account.email === 'string' ? account.email : '',
        amount: order.amount, currency: order.currency,
        paymentMethod: payment.paymentMethod ?? 'gcash', paymongoReferenceId: payment.paymentId,
        paymongoPaymentIntentId: payment.paymentIntentId, paymongoCheckoutSessionId: payment.sessionId,
        plan: order.plan, credit: order.credit, balanceAfter: topped.balance,
        status: 'paid', entitlementGranted: true, createdAt: processedAt, webhookEventId: payment.eventId });
      tx.set(eventRef, { ...evidence, processedAt });
      tx.update(orderRef, { state: 'processed', paymentId: payment.paymentId, webhookEventId: payment.eventId,
        processedAt, balanceAfter: topped.balance });
      tx.set(creditsRef, { userId: order.userId, ...topped });
      tx.update(userRef, { plan: PAYG_PLAN, apiRequestLimit: null, subscription_status: 'active', lastSubscribedAt: processedAt,
        ...(planKind(account.plan) === 'payg' ? {} : { subscriptionStartedAt: processedAt }) });
      return { duplicate: false, topUp: true };
    }
    const legacy = order.requestAllowance === undefined;
    const acceptedTerms = legacy ? legacyPaidRequestAllowance(order, signedCheckoutOffers.get(payment)) : order.requestAllowance;
    const contractsRef = db.collection('account_request_contracts').doc(order.userId);
    const requestContracts = (await resolveRequestContracts(tx, db, order.userId, account, { recoverHistorical: true })).contracts;
    const processedAt = now.toISOString();
    const { start, end: expiresAt } = renewalPeriod(account, now, order.durationDays);
    const requestPlan = order.planId ?? 'pro';
    const contracts = purchaseRequestContracts(account, requestContracts, requestPlan,
      acceptedTerms.limit);
    tx.set(paymentRef, { ...evidence, userEmail: typeof account.email === 'string' ? account.email : '',
      amount: order.amount, currency: order.currency,
      paymentMethod: payment.paymentMethod ?? 'gcash', paymongoReferenceId: payment.paymentId,
      paymongoPaymentIntentId: payment.paymentIntentId, paymongoCheckoutSessionId: payment.sessionId,
      plan: order.plan, subscriptionPeriodStart: start, subscriptionPeriodEnd: expiresAt,
      status: 'paid', entitlementGranted: true, createdAt: processedAt, webhookEventId: payment.eventId,
      ...(legacy ? { requestAllowance: acceptedTerms, requestAllowanceEvidence: 'signed_checkout_offer' } : {}) });
    tx.set(eventRef, { ...evidence, processedAt });
    tx.update(orderRef, { state: 'processed', paymentId: payment.paymentId, webhookEventId: payment.eventId,
      processedAt, subscriptionPeriodStart: start, subscriptionPeriodEnd: expiresAt,
      ...(legacy ? { requestAllowance: acceptedTerms, requestAllowanceEvidence: 'signed_checkout_offer' } : {}) });
    tx.update(userRef, { plan: order.plan, apiRequestLimit: purchaseForIntent(order.planId ?? 'pro').apiRequestLimit, subscription_status: 'active',
      subscriptionExpiresAt: expiresAt, lastSubscribedAt: processedAt,
      subscriptionStartedAt: dateMillis(account.subscriptionExpiresAt) > now.getTime()
        ? (account.subscriptionStartedAt || account.lastSubscribedAt || processedAt) : processedAt });
    tx.set(contractsRef, contracts);
    return { duplicate: false };
  });
}

export function createPaymentWebhook({ getDb, getConfig, clock = () => new Date(), report = () => {}, notifier = null, messages = null }) {
  // After a successful payment: "Your plan is active" (email + bell). Never affects fulfillment.
  const confirmPayment = async (db, payment) => {
    if (!notifier || !messages) return;
    try {
      const orders = await db.collection('payment_orders').where('paymentId', '==', payment.paymentId).limit(1).get();
      const order = orders.docs[0]?.data();
      const userId = order?.userId;
      if (!userId) return;
      const account = (await db.collection('users').doc(userId).get()).data();
      if (order.planId === 'payg' && messages.topUpReceived) {
        await notifier.notify(db, { userId, email: account?.email, id: `payment-${payment.paymentId}`,
          ...messages.topUpReceived(order.credit, order.balanceAfter) });
        return;
      }
      if (!account?.subscriptionExpiresAt) return;
      await notifier.notify(db, { userId, email: account.email, id: `payment-${payment.paymentId}`,
        ...messages.paymentReceived(account.plan, account.subscriptionExpiresAt) });
      // Admins: one notification in the admin bell, plus an email to every admin.
      const admins = (await db.collection('users').where('role', '==', 'admin').get()).docs.map(doc => doc.data());
      const adminMessage = messages.adminNewSubscription(account, account.plan, account.subscriptionExpiresAt);
      const first = await notifier.notify(db, { userId: 'admin', email: admins[0]?.email, id: `admin-payment-${payment.paymentId}`, ...adminMessage });
      if (first.created) for (const admin of admins.slice(1)) await notifier.emailOnly(admin.email, adminMessage.title, adminMessage.body);
    } catch (error) { report({ code: 'PAYMENT_NOTIFICATION_UNAVAILABLE', message: error.message }); }
  };
  return async (req, res) => {
    let verifiedPayment;
    try {
      const config = getConfig();
      const now = clock();
      requirePayment(verifyPaymentSignature(req.rawBody, req.headers['paymongo-signature'], config, now),
        'INVALID_SIGNATURE', 'Invalid webhook signature.', 403);
      let event;
      try { event = JSON.parse(req.rawBody.toString()); } catch { requirePayment(false, 'INVALID_EVENT', 'Invalid event body.', 400); }
      const payment = paymentFromEvent(event, config.mode);
      verifiedPayment = payment;
      if (!payment) return res.json({ received: true, processed: false, ignored: true,
        ...(['payment.failed', 'checkout_session.payment.failed'].includes(event.data.attributes.type) ? { reason: 'failed' } : {}) });
      const db = getDb();
      requirePaymentRuntime(db, config);
      signedCheckoutOffers.set(payment, structuredClone(event.data.attributes.data.attributes));
      const result = await fulfillPayment(db, payment, clock);
      if (result.reviewRequired) report({ code: 'PAYMENT_RECONCILIATION_REQUIRED', orderPaymentId: payment.paymentId, eventId: payment.eventId });
      if (!result.duplicate && !result.reviewRequired) await confirmPayment(db, payment);
      // Acknowledge fulfillment only after its durable atomic commit.
      return res.json({ received: true, processed: !result.duplicate && !result.reviewRequired, ...result,
        ...(result.duplicate ? { reason: 'duplicate' } : {}) });
    } catch (error) {
      report({ code: error.code || 'PAYMENT_UNAVAILABLE', ...(verifiedPayment ? {
        eventId: verifiedPayment.eventId, sessionId: verifiedPayment.sessionId, paymentId: verifiedPayment.paymentId,
      } : {}) });
      return paymentError(res, error);
    }
  };
}
