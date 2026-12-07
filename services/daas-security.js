import { authenticateCredential, sendSecurityError } from './api-key-security.js';
import { consumeAccountQuota } from './account-quota.js';
import { setRateLimitHeaders, setRetryAfter, getAllowanceWarnings } from './usage-metrics.js';

// allowanceWarnings: () => checkAllowance (usage-metrics.js); emails at 80% / 100%.
export function createDaaSSecurity({ getDb, clock = () => new Date(), cutoverAt = null, monthlyCutoverAt = null,
  allowanceWarnings = getAllowanceWarnings }) {
  const warn = (userId, usage) => {
    // Pay as you go has no allowance: its low-balance emails come from the charge.
    if (!usage || usage.period === 'payg' || !Number.isFinite(usage.limit) || !Number.isFinite(usage.used) || usage.used < usage.limit * 0.8) return;
    void Promise.resolve().then(allowanceWarnings).then(check => check?.(userId, usage, clock())).catch(() => {});
  };
  return {
    authenticateApiKey: async (req, res, next) => {
      req.startTime = Date.now();
      res.set('Cache-Control', 'no-store');
      try {
        const credential = req.headers['x-api-key'] || req.query.apiKey;
        req.apiKeyData = await authenticateCredential(getDb(), credential, clock());
        req.apiCredential = credential;
        return next();
      } catch (error) {
        // Keep authentication-failure telemetry without logging credentials or query strings.
        try {
          await getDb().collection('audit_logs').add({ action: 'Authentication Failure',
            userId: 'Unknown', endpoint: req.path, status: error.status || 503, timestamp: clock() });
        } catch { /* Access still fails closed when telemetry is unavailable. */ }
        return sendSecurityError(res, error);
      }
    },
    enforceRequestLimit: async (req, res, next) => {
      if (!req.apiKeyData?.id || !req.apiKeyData?.userId) {
        return res.status(401).json({ error: 'Unauthorized', message: 'API key authentication required.' });
      }
      try {
        const result = await consumeAccountQuota(getDb(), {
          keyId: req.apiKeyData.id, userId: req.apiKeyData.userId, credential: req.apiCredential,
          allowedPlans: req.requiredApiPlans, paidSubscriptionRequired: req.paidSubscriptionRequired === true,
          clock, cutoverAt, monthlyCutoverAt,
        });
        req.apiKeyData = result.key;
        req.userPlanData = result.account;
        req.userPlan = result.account.plan;
        req.requestUsage = result.usage;
        // Pro / Pro Max: the catalog route charges the variants it actually sends.
        req.productCharge = result.productCharge || null;
        setRateLimitHeaders(res, result.usage);
        warn(req.apiKeyData.userId, result.usage);
        delete req.apiCredential;
        return next();
      } catch (error) {
        delete req.apiCredential;
        const quota = error?.details?.quota;
        if (error?.status === 429 && quota) {
          setRateLimitHeaders(res, quota);
          setRetryAfter(res, quota.resetsAt, clock());
          warn(req.apiKeyData.userId, quota);
        }
        return sendSecurityError(res, error);
      }
    },
  };
}

// The following enforceRequestLimit middleware verifies the plan in the same
// transaction as quota consumption, preventing an entitlement-read race.
export function requirePlan(allowedPlans) {
  return (req, res, next) => {
    req.requiredApiPlans = allowedPlans.map(plan => plan.toLowerCase());
    return next();
  };
}
export function requirePaidSubscription(req, _res, next) {
  req.paidSubscriptionRequired = true;
  return next();
}
