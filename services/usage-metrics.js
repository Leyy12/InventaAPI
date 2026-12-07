// API usage counts: every DaaS request made with a recognised API key is counted per
// key per UTC day (api_usage_daily/{keyId}_{YYYY-MM-DD}): total, by status class,
// by status code, by endpoint and by hour. The counts drive the usage history in the
// dashboard, two security alerts and the rate-limit headers.
//
//   api_key_rejections  50+ refused requests (401/403/429) on one key within an hour
//   api_key_spike       a key's requests this hour reach 100+ and are more than 3x its
//                       average hour over the previous 7 days
//
// Counting is best effort: a failed count never fails the request.
import { getSecurityAlerts } from './security-alerts.js';
import { REJECTION_ALERT_THRESHOLD, SPIKE_MIN_REQUESTS, SPIKE_FACTOR } from '../functions/system-limits.mjs';

export const USAGE_COLLECTION = 'api_usage_daily';
export const REJECTION_THRESHOLD = REJECTION_ALERT_THRESHOLD;
export { SPIKE_MIN_REQUESTS, SPIKE_FACTOR };
const BASELINE_DAYS = 7;

export const utcDay = date => date.toISOString().slice(0, 10);
export const usageDocId = (keyId, day) => `${keyId}_${day}`;
export function statusClass(code) {
  const status = Number(code);
  return status >= 500 ? '5xx' : status >= 400 ? '4xx' : status >= 300 ? '3xx' : '2xx';
}
// "/api/v1/daas/catalog?x=1" → "catalog"; only simple names become map keys.
export function endpointName(path) {
  const name = String(path || '').split('?')[0].replace(/\/+$/u, '').split('/').pop() || 'root';
  return /^[a-z][a-z0-9-]{0,39}$/u.test(name) ? name : 'other';
}
const REFUSED = new Set([401, 403, 429]);
const count = value => (Number.isSafeInteger(value) && value >= 0 ? value : 0);

// Hour counts at which the spike check runs (100, 200, 400, …), so it reads history rarely.
const spikeCheckpoint = n => n >= SPIKE_MIN_REQUESTS && Number.isInteger(Math.log2(n / SPIKE_MIN_REQUESTS));

export function createUsageMetrics({ getDb, alerts = getSecurityAlerts, clock = () => new Date(), log = console }) {
  const db = () => getDb();

  async function averageHour(keyId, now) {
    const days = Array.from({ length: BASELINE_DAYS }, (_, i) => utcDay(new Date(now.getTime() - (i + 1) * 86400000)));
    const docs = await Promise.all(days.map(day => db().collection(USAGE_COLLECTION).doc(usageDocId(keyId, day)).get()));
    const withData = docs.filter(doc => doc.exists);
    if (!withData.length) return null; // no history yet: nothing to compare with
    return withData.reduce((sum, doc) => sum + count(doc.data().total), 0) / (BASELINE_DAYS * 24);
  }

  async function alert(event) {
    try { await (await alerts())?.record(event); } catch { /* best effort */ }
  }

  // One request: { userId, keyId, keyName, endpoint, statusCode }.
  async function record({ userId, keyId, keyName = null, endpoint, statusCode }) {
    if (!userId || !keyId) return null;
    try {
      const now = clock();
      const day = utcDay(now), hour = String(now.getUTCHours()).padStart(2, '0');
      const status = Number(statusCode) || 0;
      const cls = statusClass(status), name = endpointName(endpoint);
      const refused = REFUSED.has(status);
      const ref = db().collection(USAGE_COLLECTION).doc(usageDocId(keyId, day));
      const after = await db().runTransaction(async tx => {
        const data = (await tx.get(ref)).data() || {};
        const bump = (map, key) => ({ ...(map || {}), [key]: count(map?.[key]) + 1 });
        const next = { userId, keyId, keyName: keyName || data.keyName || null, day,
          total: count(data.total) + 1, status: bump(data.status, cls), codes: bump(data.codes, String(status)),
          endpoints: bump(data.endpoints, name), hours: bump(data.hours, hour),
          refusedHours: refused ? bump(data.refusedHours, hour) : (data.refusedHours || {}), updatedAt: now.toISOString() };
        tx.set(ref, next);
        return next;
      });
      const hourCount = after.hours[hour];
      if (refused && after.refusedHours[hour] === REJECTION_THRESHOLD) {
        await alert({ userId, type: 'api_key_rejections', details: { keyName: after.keyName || 'API key', count: REJECTION_THRESHOLD,
          codes: Object.entries(after.codes).filter(([code]) => REFUSED.has(Number(code))).map(([code, n]) => `${code}: ${n}`).join(', ') } });
      }
      if (spikeCheckpoint(hourCount)) {
        const baseline = await averageHour(keyId, now);
        if (baseline !== null && hourCount > SPIKE_FACTOR * Math.max(baseline, 1)) {
          await alert({ userId, type: 'api_key_spike', details: { keyName: after.keyName || 'API key', count: hourCount,
            average: Math.round(baseline * 10) / 10 } });
        }
      }
      return after;
    } catch (error) {
      log.warn?.(`[Usage] Request was not counted: ${error.message}`);
      return null;
    }
  }

  const period = days => {
    const now = clock();
    const span = Math.min(Math.max(Number.parseInt(days, 10) || 30, 1), 90);
    return { now, span, since: utcDay(new Date(now.getTime() - (span - 1) * 86400000)) };
  };

  // Usage of one account for the last `days` days (default 30), from its daily rows.
  async function accountUsage(userId, { days = 30 } = {}) {
    const { now, span, since } = period(days);
    const snapshot = await db().collection(USAGE_COLLECTION).where('userId', '==', userId).where('day', '>=', since).get();
    return summarize(snapshot.docs.map(doc => doc.data()).filter(row => row.userId === userId), { now, span, since });
  }

  // Every account's usage for the admin panel: the same totals as accountUsage over all
  // rows, plus one line per account (today, month, period, errors, keys, last active day).
  async function allUsage({ days = 30 } = {}) {
    const { now, span, since } = period(days);
    const snapshot = await db().collection(USAGE_COLLECTION).where('day', '>=', since).get();
    const rows = snapshot.docs.map(doc => doc.data()).filter(row => row?.userId && typeof row.day === 'string' && row.day >= since);
    const summary = summarize(rows, { now, span, since });
    const today = utcDay(now), month = today.slice(0, 7);
    const accounts = new Map();
    for (const row of rows) {
      const total = count(row.total), errors = count(row.status?.['4xx']) + count(row.status?.['5xx']);
      const entry = accounts.get(row.userId) || { userId: row.userId, today: 0, month: 0, period: 0, errors: 0, refused: 0,
        keys: new Set(), lastDay: null };
      entry.period += total; entry.errors += errors;
      entry.refused += [...REFUSED].reduce((sum, code) => sum + count(row.codes?.[String(code)]), 0);
      if (row.day === today) entry.today += total;
      if (row.day.startsWith(month)) entry.month += total;
      if (row.keyId) entry.keys.add(row.keyId);
      if (total && (!entry.lastDay || row.day > entry.lastDay)) entry.lastDay = row.day;
      accounts.set(row.userId, entry);
    }
    summary.accounts = [...accounts.values()].map(({ keys, ...entry }) => ({ ...entry, keys: keys.size,
      errorRate: entry.period ? Math.round((entry.errors / entry.period) * 10000) / 100 : 0 }))
      .sort((a, b) => b.period - a.period || a.userId.localeCompare(b.userId));
    return summary;
  }

  function summarize(rows, { now, span, since }) {
    const today = utcDay(now), month = today.slice(0, 7);
    const daily = new Map(Array.from({ length: span }, (_, i) => {
      const day = utcDay(new Date(now.getTime() - (span - 1 - i) * 86400000));
      return [day, { day, total: 0, success: 0, clientErrors: 0, serverErrors: 0 }];
    }));
    const keys = new Map(), endpoints = {}, codes = {};
    const hours = Array.from({ length: 24 }, () => 0);
    let todayTotal = 0, monthTotal = 0, periodTotal = 0;
    for (const row of rows) {
      const total = count(row.total);
      const entry = daily.get(row.day);
      if (entry) {
        entry.total += total;
        entry.success += count(row.status?.['2xx']) + count(row.status?.['3xx']);
        entry.clientErrors += count(row.status?.['4xx']);
        entry.serverErrors += count(row.status?.['5xx']);
      }
      periodTotal += total;
      if (row.day === today) {
        todayTotal += total;
        for (const [hour, n] of Object.entries(row.hours || {})) if (/^\d{2}$/u.test(hour) && Number(hour) < 24) hours[Number(hour)] += count(n);
      }
      if (row.day.startsWith(month)) monthTotal += total;
      const key = keys.get(row.keyId) || { keyId: row.keyId, keyName: row.keyName || null, today: 0, month: 0, period: 0 };
      key.keyName ||= row.keyName || null;
      key.period += total; if (row.day === today) key.today += total; if (row.day.startsWith(month)) key.month += total;
      keys.set(row.keyId, key);
      for (const [name, n] of Object.entries(row.endpoints || {})) endpoints[name] = (endpoints[name] || 0) + count(n);
      for (const [code, n] of Object.entries(row.codes || {})) codes[code] = (codes[code] || 0) + count(n);
    }
    const errors = [...daily.values()].reduce((sum, d) => sum + d.clientErrors + d.serverErrors, 0);
    return {
      days: span, since, today: todayTotal, month: monthTotal, period: periodTotal,
      errorRate: periodTotal ? Math.round((errors / periodTotal) * 10000) / 100 : 0,
      daily: [...daily.values()], hoursToday: hours,
      keys: [...keys.values()].sort((a, b) => b.period - a.period),
      endpoints, codes,
    };
  }

  return { record, accountUsage, allUsage };
}

let shared;
export async function getUsageMetrics() {
  if (shared) return shared;
  const { getDataStore } = await import('../database/data-store.js');
  shared = createUsageMetrics({ getDb: () => getDataStore() });
  return shared;
}

// ── HTTP ──────────────────────────────────────────────────────────────────────

// Express middleware for the DaaS router: counts each response of a recognised key.
export function usageMeter({ metrics = getUsageMetrics } = {}) {
  return (req, res, next) => {
    res.on('finish', () => {
      const key = req.apiKeyData;
      if (!key?.id || !key?.userId) return;
      void metrics().then(m => m.record({ userId: key.userId, keyId: key.id, keyName: key.name,
        endpoint: req.originalUrl || req.path, statusCode: res.statusCode })).catch(() => {});
    });
    next();
  };
}

// Standard rate-limit headers from the account allowance the request was admitted under.
export function setRateLimitHeaders(res, usage) {
  if (!usage || typeof usage !== 'object') return;
  const reset = Date.parse(usage.resetsAt || '');
  if (Number.isFinite(reset)) res.set('X-RateLimit-Reset', String(Math.ceil(reset / 1000)));
  if (usage.limit === null || usage.unlimited) { res.set('X-RateLimit-Limit', 'unlimited'); return; }
  if (Number.isFinite(usage.limit)) {
    res.set('X-RateLimit-Limit', String(usage.limit));
    const remaining = Number.isFinite(usage.remaining) ? usage.remaining : Number.isFinite(usage.used) ? usage.limit - usage.used : null;
    if (remaining !== null) res.set('X-RateLimit-Remaining', String(Math.max(0, remaining)));
  }
}
export function setRetryAfter(res, resetsAt, now = new Date()) {
  const reset = Date.parse(resetsAt || '');
  if (Number.isFinite(reset)) res.set('Retry-After', String(Math.max(1, Math.ceil((reset - now.getTime()) / 1000))));
}

// GET /api/v1/account/usage?days=30 for the signed-in account.
export function createAccountUsageHandler({ verifyIdToken, metrics = getUsageMetrics }) {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const token = /^Bearer (\S+)$/u.exec(req.headers?.authorization || '')?.[1];
    if (!token) return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: 'Sign in first.' });
    let user;
    try { user = await verifyIdToken(token); }
    catch { return res.status(401).json({ success: false, code: 'AUTH_INVALID', error: 'Please sign in again.' }); }
    try { return res.json({ success: true, ...(await (await metrics()).accountUsage(user.uid, { days: req.query?.days })) }); }
    catch (error) {
      console.warn('[Usage] Account usage unavailable:', error.message);
      return res.status(503).json({ success: false, code: 'UNAVAILABLE', error: 'Usage is unavailable right now.' });
    }
  };
}

// GET /api/v1/admin/usage?days=30: every account's usage (admins only; the route checks
// the role first). Each account line adds its name, email and plan from users/{uid}.
export const ADMIN_USAGE_MAX_ACCOUNTS = 1000;
export function createAdminUsageHandler({ getDb, metrics = getUsageMetrics, log = console }) {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const unknown = Object.keys(req.query || {}).filter(name => name !== 'days');
    if (unknown.length) return res.status(400).json({ code: 'UNKNOWN_FIELD', error: `Unknown parameter: ${unknown[0]}. Only days is accepted.` });
    const raw = req.query?.days;
    if (raw !== undefined && !/^(?:[1-9]|[1-8]\d|90)$/u.test(String(raw))) {
      return res.status(400).json({ code: 'INVALID_DAYS', error: 'days must be a whole number from 1 to 90.' });
    }
    try {
      const usage = await (await metrics()).allUsage({ days: raw ?? 30 });
      const accountCount = usage.accounts.length, truncated = accountCount > ADMIN_USAGE_MAX_ACCOUNTS;
      const lines = usage.accounts.slice(0, ADMIN_USAGE_MAX_ACCOUNTS);
      const db = getDb();
      const profiles = await Promise.all(lines.map(line => db.collection('users').doc(line.userId).get()
        .then(doc => (doc.exists ? doc.data() : null), () => null)));
      usage.accounts = lines.map((line, i) => {
        const profile = profiles[i] || {};
        const text = value => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 200) : null);
        return { ...line, name: text(profile.businessName) || text(profile.fullName), email: text(profile.email),
          plan: text(profile.plan), deleted: !profiles[i] };
      });
      return res.json({ success: true, ...usage, accountCount, truncated });
    } catch (error) {
      log.warn?.('[Usage] Admin usage unavailable:', error.message);
      return res.status(503).json({ code: 'UNAVAILABLE', error: 'Usage is unavailable right now.' });
    }
  };
}

// ── Allowance warnings ───────────────────────────────────────────────────────
// Email + bell when an account reaches 80% and 100% of its allowance (daily requests
// or monthly products), once per level per allowance window. The notification id
// makes each one idempotent across server instances.
const fullDate = iso => new Date(iso).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Manila' });
export function allowanceMessage(level, usage) {
  const monthly = usage.period === 'monthly';
  const unit = monthly || usage.unit === 'products' ? 'products' : 'requests';
  const what = monthly ? "this month's product allowance" : "today's request allowance";
  const amounts = `${usage.used.toLocaleString('en-US')} of ${usage.limit.toLocaleString('en-US')} ${unit}`;
  const reset = usage.resetsAt ? ` It resets on ${fullDate(usage.resetsAt)} (Philippine time).` : '';
  return level === 100
    ? { title: monthly ? 'Monthly allowance used up' : 'Daily allowance used up',
      body: `You have used all of ${what} (${amounts}). API requests are refused with HTTP 429 until it resets.${reset} Upgrade in Plan & Billing for a higher allowance.` }
    : { title: `You have used ${level}% of your allowance`,
      body: `You have used ${level}% of ${what} (${amounts}).${reset} When it runs out, API requests are refused until it resets.` };
}

export function createAllowanceWarnings({ getDb, notifier, log = console }) {
  const sent = new Set();
  return async function checkAllowance(userId, usage, now = new Date()) {
    try {
      if (!userId || !notifier || !usage || usage.unlimited || usage.period === 'payg' || !Number.isFinite(usage.limit) || usage.limit <= 0 || !Number.isFinite(usage.used)) return null;
      const ratio = usage.used / usage.limit;
      const level = ratio >= 1 ? 100 : ratio >= 0.8 ? 80 : null;
      if (!level) return null;
      const id = `usage${level}_${userId}_${usage.window || utcDay(now)}`.replace(/[^A-Za-z0-9_-]/gu, '-');
      if (sent.has(id)) return null;
      if (sent.size > 10000) sent.clear();
      sent.add(id);
      const email = (await getDb().collection('users').doc(userId).get()).data()?.email || null;
      return await notifier.notify(getDb(), { id, userId, email, type: 'usage_warning', ...allowanceMessage(level, usage),
        meta: { level, window: usage.window || null } });
    } catch (error) {
      log.warn?.(`[Usage] Allowance warning not sent: ${error.message}`);
      return null;
    }
  };
}

let sharedWarnings;
export async function getAllowanceWarnings() {
  if (sharedWarnings) return sharedWarnings;
  const [{ getDataStore }, { createCustomerNotifier }] = await Promise.all([import('../database/data-store.js'), import('./customer-notify.js')]);
  sharedWarnings = createAllowanceWarnings({ getDb: () => getDataStore(), notifier: createCustomerNotifier() });
  return sharedWarnings;
}

// ── Pay-as-you-go balance warnings ──────────────────────────────────────────
// Email + bell when the balance falls to 20% of the last top-up and when it runs
// out; once per level per top-up (the id holds the top-up count).
export function createBalanceWarnings({ getDb, notifier, messageFor, log = console }) {
  return async function checkBalance(userId, level, usage, topUps = 0) {
    try {
      if (!userId || !notifier || ![0, 20].includes(level) || !usage) return null;
      const id = `payg${level}_${userId}_${topUps}`.replace(/[^A-Za-z0-9_-]/gu, '-');
      const email = (await getDb().collection('users').doc(userId).get()).data()?.email || null;
      return await notifier.notify(getDb(), { id, userId, email, type: 'balance_warning',
        ...messageFor(level, usage.balanceCentavos), meta: { level, topUps } });
    } catch (error) {
      log.warn?.(`[Usage] Balance warning not sent: ${error.message}`);
      return null;
    }
  };
}

let sharedBalanceWarnings;
export async function getBalanceWarnings() {
  if (sharedBalanceWarnings) return sharedBalanceWarnings;
  const [{ getDataStore }, { createCustomerNotifier }, { balanceMessage }] = await Promise.all([
    import('../database/data-store.js'), import('./customer-notify.js'), import('./payg-credits.js')]);
  sharedBalanceWarnings = createBalanceWarnings({ getDb: () => getDataStore(), notifier: createCustomerNotifier(), messageFor: balanceMessage });
  return sharedBalanceWarnings;
}
