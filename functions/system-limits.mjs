// Every limit InventaAPI enforces, in one place. The code that enforces a limit
// imports its number from here, and GET /api/v1/limits, the pricing page, the API
// docs and the dashboard read the same numbers, so they can't drift apart.
// Plan numbers live in entitlement-limits.mjs and request-limit-policy.mjs
// (existing imports), and are re-exported and described here.
import {
  TRIAL_MAX_PRODUCTS, TRIAL_MAX_ACTIVE_KEYS, PRO_MONTHLY_PRODUCT_LIMIT, PRO_MAX_MONTHLY_PRODUCT_LIMIT,
  PRO_KEY_PRODUCT_LIMIT, PRO_MAX_KEY_PRODUCT_LIMIT, PRO_MAX_SEGMENT_KEYS,
  PAYG_KEY_PRODUCT_LIMIT, PAYG_CENTAVOS_PER_PRODUCT, PAYG_PRICE_PER_THOUSAND_CENTAVOS, PAYG_TOP_UP_CENTAVOS,
  PAYG_LOW_BALANCE_PERCENT, PAYG_MAX_CAP_CENTAVOS,
} from './entitlement-limits.mjs';
import { DEFAULT_REQUEST_LIMITS } from './request-limit-policy.mjs';

const MINUTE = 60 * 1000;

export const TRIAL_DAYS = 7;

// IP rate limits (per IP address, rolling 1-minute window).
export const APP_IP_LIMIT = Object.freeze({ windowMs: MINUTE, max: 300 }); // dashboard / admin: /api/*
export const DAAS_IP_LIMIT = Object.freeze({ windowMs: MINUTE, max: 60 }); // public product API: /daas/*

// Request body size.
export const JSON_BODY_LIMIT = '10mb';
export const WEBHOOK_BODY_LIMIT = '1mb';

// The same GET from the same key within this window gets the first answer and is
// not counted again.
export const REPEAT_GUARD_WINDOW_MS = 2000;

// Sign-in protection (per IP, 15-minute window unless noted).
export const AUTH_EMAIL_IP_LIMIT = Object.freeze({ windowMs: 15 * MINUTE, max: 10 }); // verification and reset emails
export const MFA_RECOVER_IP_LIMIT = Object.freeze({ windowMs: 15 * MINUTE, max: 20 }); // recovery-code attempts
export const FAILED_LOGIN_REPORT_IP_LIMIT = Object.freeze({ windowMs: 15 * MINUTE, max: 30 });
export const MFA_RECOVERY_MAX_FAILED = 5; // per account, then locked for:
export const MFA_RECOVERY_LOCK_MS = 15 * MINUTE;
// Sensitive actions (API keys, plan change, account deletion, new recovery codes) need an
// authenticator code entered within this time, or the person is asked for it again.
export const MFA_STEP_UP_MAX_AGE_MS = 10 * MINUTE;
export const FAILED_LOGIN_ALERT_THRESHOLD = 5; // wrong passwords in 15 minutes → email alert
export const FAILED_LOGIN_WINDOW_MS = 15 * MINUTE;

// Usage alerts (per key).
export const REJECTION_ALERT_THRESHOLD = 50; // refused requests (401/403/429) in one hour
export const SPIKE_MIN_REQUESTS = 100; // an hour needs at least this many requests…
export const SPIKE_FACTOR = 3; // …and 3× the key's usual hour to count as a spike
export const ALLOWANCE_WARNING_PERCENTS = Object.freeze([80, 100]);

export {
  TRIAL_MAX_PRODUCTS, TRIAL_MAX_ACTIVE_KEYS, PRO_MONTHLY_PRODUCT_LIMIT, PRO_MAX_MONTHLY_PRODUCT_LIMIT,
  PRO_KEY_PRODUCT_LIMIT, PRO_MAX_KEY_PRODUCT_LIMIT, PRO_MAX_SEGMENT_KEYS, DEFAULT_REQUEST_LIMITS,
};

const bytes = size => Number.parseInt(size, 10) * 1024 * 1024;

// The public description: GET /api/v1/limits, the pricing page, docs and dashboard.
// `max` is the last request that is still allowed; the next one is refused.
export const LIMITS = Object.freeze({
  plans: {
    free_trial: { name: 'Free Trial', days: TRIAL_DAYS, maxProducts: TRIAL_MAX_PRODUCTS, apiKeys: TRIAL_MAX_ACTIVE_KEYS,
      monthlyProducts: null, note: 'Calls do not use up an allowance.' },
    pro: { name: 'Pro', apiKeys: 1, maxProducts: PRO_KEY_PRODUCT_LIMIT, monthlyProducts: PRO_MONTHLY_PRODUCT_LIMIT,
      note: 'Each product variant a catalog response sends counts as one. Resets on the 1st of each month (UTC).' },
    pro_max: { name: 'Pro Max', apiKeys: 1, segments: PRO_MAX_SEGMENT_KEYS, maxProducts: PRO_MAX_KEY_PRODUCT_LIMIT,
      monthlyProducts: PRO_MAX_MONTHLY_PRODUCT_LIMIT,
      note: 'One allowance shared by Grocery, Pharmacy and Hardware. Resets on the 1st of each month (UTC).' },
    payg: { name: 'Pay as you go', apiKeys: 1, segments: PRO_MAX_SEGMENT_KEYS, maxProducts: PAYG_KEY_PRODUCT_LIMIT,
      monthlyProducts: null, centavosPerProduct: PAYG_CENTAVOS_PER_PRODUCT, pricePerThousandCentavos: PAYG_PRICE_PER_THOUSAND_CENTAVOS,
      topUpCentavos: PAYG_TOP_UP_CENTAVOS, lowBalancePercent: PAYG_LOW_BALANCE_PERCENT, maxMonthlyCapCentavos: PAYG_MAX_CAP_CENTAVOS,
      note: 'Prepaid, no monthly fee: ₱50 per 1,000 products (each variant counts as one, a variant an app already received this month is free). Empty balance: HTTP 402. Optional monthly spending cap: HTTP 429.' },
  },
  rateLimits: [
    { id: 'daas_ip', label: 'Product API (/daas)', max: DAAS_IP_LIMIT.max, windowSeconds: DAAS_IP_LIMIT.windowMs / 1000, per: 'IP address' },
    { id: 'app_ip', label: 'Dashboard API (/api)', max: APP_IP_LIMIT.max, windowSeconds: APP_IP_LIMIT.windowMs / 1000, per: 'IP address' },
    { id: 'auth_email', label: 'Verification and password-reset emails', max: AUTH_EMAIL_IP_LIMIT.max, windowSeconds: AUTH_EMAIL_IP_LIMIT.windowMs / 1000, per: 'IP address' },
    { id: 'mfa_recover', label: 'Recovery-code attempts', max: MFA_RECOVER_IP_LIMIT.max, windowSeconds: MFA_RECOVER_IP_LIMIT.windowMs / 1000, per: 'IP address' },
  ],
  requests: {
    repeatWindowSeconds: REPEAT_GUARD_WINDOW_MS / 1000,
    maxBodyBytes: bytes(JSON_BODY_LIMIT),
    maxWebhookBodyBytes: bytes(WEBHOOK_BODY_LIMIT),
  },
  security: {
    recoveryCodeFailuresBeforeLock: MFA_RECOVERY_MAX_FAILED, recoveryLockMinutes: MFA_RECOVERY_LOCK_MS / MINUTE,
    mfaReconfirmMinutes: MFA_STEP_UP_MAX_AGE_MS / MINUTE,
    failedLoginAlertAfter: FAILED_LOGIN_ALERT_THRESHOLD, failedLoginWindowMinutes: FAILED_LOGIN_WINDOW_MS / MINUTE,
    rejectionAlertPerHour: REJECTION_ALERT_THRESHOLD, spikeMinRequests: SPIKE_MIN_REQUESTS, spikeFactor: SPIKE_FACTOR,
    allowanceWarningPercents: ALLOWANCE_WARNING_PERCENTS,
  },
});
