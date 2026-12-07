// Security alerts: an email (and a bell notification) when something happens to an
// account that its owner should know about, plus a security log they can read.
//
//   new_device           sign-in from a browser/OS this account has not used before
//   failed_logins        5 wrong passwords within 15 minutes
//   password_changed     password set with a reset code
//   mfa_enabled / mfa_disabled / mfa_recovery_used / mfa_recovery_locked
//   api_key_replaced / api_key_revoked
//   api_key_new_app      an API key used from a new website or network
//   api_key_rejections   50+ refused requests on a key within an hour (usage-metrics.js)
//   api_key_spike        requests this hour > 3x the key's usual hour (usage-metrics.js)
//   signed_out_everywhere
//
// Every event is stored in security_events (and audit_logs for the admin Audit page).
// Emails are throttled per account and alert type, so an attacker cannot flood an
// inbox. Alerting is best effort: it never blocks or undoes the action itself.
import { createHash } from 'node:crypto';
import { FAILED_LOGIN_WINDOW_MS, FAILED_LOGIN_ALERT_THRESHOLD } from '../functions/system-limits.mjs';

export const EVENTS_COLLECTION = 'security_events';
export const STATE_COLLECTION = 'security_state';
export { FAILED_LOGIN_WINDOW_MS };
export const FAILED_LOGIN_THRESHOLD = FAILED_LOGIN_ALERT_THRESHOLD;
const THROTTLE_MS = 15 * 60 * 1000;
const LONG_THROTTLE_MS = 60 * 60 * 1000;
const MAX_DEVICES = 20, MAX_SESSIONS = 50;
const SITE = 'https://inventaapi.shop';

// Browser and operating system from a User-Agent; good enough to tell devices apart.
export function describeDevice(userAgent) {
  const ua = typeof userAgent === 'string' ? userAgent.slice(0, 512) : '';
  const browser = /Edg\//u.test(ua) ? 'Edge' : /OPR\/|Opera/u.test(ua) ? 'Opera' : /Firefox\//u.test(ua) ? 'Firefox'
    : /Chrome\//u.test(ua) ? 'Chrome' : /Safari\//u.test(ua) ? 'Safari' : /curl|python|node|axios|postman|okhttp/iu.test(ua) ? 'Script or tool'
    : 'Unknown browser';
  const os = /Windows/u.test(ua) ? 'Windows' : /Android/u.test(ua) ? 'Android' : /iPhone|iPad|iPod/u.test(ua) ? 'iOS'
    : /Mac OS X|Macintosh/u.test(ua) ? 'macOS' : /CrOS/u.test(ua) ? 'ChromeOS' : /Linux/u.test(ua) ? 'Linux' : 'Unknown system';
  return { browser, os, label: `${browser} on ${os}`, key: createHash('sha256').update(`${browser}|${os}`).digest('hex').slice(0, 16) };
}

const when = date => new Date(date).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Manila' });
const IF_NOT_YOU = 'If this was not you: reset your password from the login page ("Forgot password"), turn on two-factor authentication '
  + `and press "Sign out everywhere" in Settings → Security (${SITE}/dashboard/security).`;

// Title, body, severity and throttle of each alert type.
export const ALERTS = {
  new_device: e => ({ severity: 'warning', title: 'New sign-in to your account',
    body: `Your account was signed in from ${e.details.device} at ${when(e.at)} (Philippine time)${e.ip ? `, IP address ${e.ip}` : ''}.\n\nIf this was you, no action is needed. ${IF_NOT_YOU}` }),
  failed_logins: e => ({ severity: 'critical', throttleMs: LONG_THROTTLE_MS, admin: true, title: 'Several failed sign-in attempts',
    body: `Someone entered a wrong password for your account ${e.details.attempts} times in the last 15 minutes (latest at ${when(e.at)}, Philippine time${e.ip ? `, IP address ${e.ip}` : ''}).\n\nIf this was not you, your password may be targeted. Choose a strong, unique password and turn on two-factor authentication in Settings → Security.` }),
  password_changed: e => ({ severity: 'warning', title: 'Your password was changed',
    body: `The password for your account was changed at ${when(e.at)} (Philippine time) and all devices were signed out.\n\nIf you did not do this, reset your password right away from the login page ("Forgot password") and contact support.` }),
  mfa_enabled: e => ({ severity: 'info', title: 'Two-factor authentication is on',
    body: `Two-factor authentication was turned on at ${when(e.at)} (Philippine time). From now on you will enter a code from your authenticator app when you sign in. Keep your recovery codes in a safe place.` }),
  mfa_disabled: e => ({ severity: 'warning', title: 'Two-factor authentication was turned off',
    body: `Two-factor authentication was turned off at ${when(e.at)} (Philippine time)${e.ip ? ` from IP address ${e.ip}` : ''}. Your password alone now opens your account.\n\n${IF_NOT_YOU}` }),
  mfa_recovery_used: e => ({ severity: 'critical', admin: true, title: 'A recovery code was used',
    body: `Someone signed in with one of your recovery codes at ${when(e.at)} (Philippine time)${e.ip ? `, IP address ${e.ip}` : ''}. Two-factor authentication is now off for your account.\n\n${IF_NOT_YOU}` }),
  mfa_recovery_locked: e => ({ severity: 'critical', throttleMs: LONG_THROTTLE_MS, admin: true, title: 'Too many wrong recovery codes',
    body: `Wrong recovery codes were entered 5 times for your account (latest at ${when(e.at)}, Philippine time${e.ip ? `, IP address ${e.ip}` : ''}). Recovery is locked for 15 minutes.\n\nSomeone may know your password. Change it from the login page ("Forgot password").` }),
  api_key_replaced: e => ({ severity: 'info', throttleMs: 0, title: 'An API key was regenerated',
    body: `Your API key "${e.details.keyName}" was regenerated at ${when(e.at)} (Philippine time). The old key no longer works; update your apps with the new one.` }),
  api_key_revoked: e => ({ severity: 'info', throttleMs: 0, title: 'An API key was revoked',
    body: `Your API key "${e.details.keyName}" was revoked at ${when(e.at)} (Philippine time). Requests with it are now refused.` }),
  api_key_new_app: e => ({ severity: 'warning', title: 'Your API key was used from a new place',
    body: `Your API key "${e.details.keyName}" was used from a new ${e.details.kind === 'domain' ? 'website' : 'network'}: ${e.details.label}, at ${when(e.at)} (Philippine time).\n\nIf you do not recognise it, block it in API Keys → Apps and regenerate the key (${SITE}/dashboard/api-keys).` }),
  api_key_rejections: e => ({ severity: 'warning', throttleMs: LONG_THROTTLE_MS, title: 'Many refused requests on your API key',
    body: `Your API key "${e.details.keyName}" had ${e.details.count} refused requests within an hour (latest at ${when(e.at)}, Philippine time). Refused today by status: ${e.details.codes || 'n/a'}.\n\n401/403 can mean a wrong or blocked key or an app you blocked; 429 means the allowance or rate limit was reached. If you do not recognise this traffic, regenerate the key in API Keys (${SITE}/dashboard/api-keys).` }),
  api_key_spike: e => ({ severity: 'warning', throttleMs: LONG_THROTTLE_MS, title: 'Unusual jump in API requests',
    body: `Your API key "${e.details.keyName}" made ${e.details.count} requests in the current hour (at ${when(e.at)}, Philippine time), more than 3 times its usual ${e.details.average} per hour over the last 7 days.\n\nIf this is expected (a launch or a batch job), no action is needed. Otherwise check API Keys → Apps for unknown users of the key and regenerate it (${SITE}/dashboard/api-keys).` }),
  signed_out_everywhere: e => ({ severity: 'info', throttleMs: 0, title: 'Signed out on all devices',
    body: `All devices were signed out of your account at ${when(e.at)} (Philippine time)${e.ip ? ` by a request from IP address ${e.ip}` : ''}.` }),
};
export const ALERT_TYPES = Object.freeze(Object.keys(ALERTS));

export function createSecurityAlerts({ getDb, notifier, clock = () => new Date(), log = console, lookupSession = null }) {
  const db = () => getDb();
  const stateRef = uid => db().collection(STATE_COLLECTION).doc(uid);
  const emailOf = async (uid, email) => email || (await db().collection('users').doc(uid).get()).data()?.email || null;

  // Records one event and, unless that alert type was sent recently, notifies the owner.
  async function record({ userId, email = null, type, ip = null, userAgent = null, details = {} }) {
    if (!userId || !ALERTS[type]) return { recorded: false };
    try {
      const at = clock();
      const alert = ALERTS[type]({ at, ip, details });
      const throttleMs = alert.throttleMs ?? THROTTLE_MS;
      const device = userAgent ? describeDevice(userAgent).label : details.device || null;
      const throttled = await db().runTransaction(async tx => {
        const ref = stateRef(userId);
        const state = (await tx.get(ref)).data() || {};
        const last = Date.parse(state.lastAlerts?.[type] || '') || 0;
        if (throttleMs && at.getTime() - last < throttleMs) return true;
        tx.set(ref, { ...state, userId, lastAlerts: { ...(state.lastAlerts || {}), [type]: at.toISOString() } });
        return false;
      });
      await db().collection(EVENTS_COLLECTION).add({ userId, type, severity: alert.severity, title: alert.title,
        ip, device, details, emailed: !throttled, createdAt: at });
      await db().collection('audit_logs').add({ action: `Security: ${alert.title}`, userId, userEmail: email || null,
        details: `${type}${ip ? ` from ${ip}` : ''}${device ? ` (${device})` : ''}`, timestamp: at }).catch(() => {});
      if (throttled || !notifier) return { recorded: true, emailed: false };
      const to = await emailOf(userId, email);
      const sent = await notifier.notify(db(), { userId, email: to, type: 'security_alert', title: alert.title, body: alert.body,
        meta: { securityEvent: type } });
      if (alert.admin) {
        await notifier.notify(db(), { userId: 'admin', type: 'security_alert', title: `Security: ${alert.title}`,
          body: `${to || userId}: ${alert.body.split('\n')[0]}`, meta: { securityEvent: type, accountId: userId } }).catch(() => {});
      }
      return { recorded: true, emailed: !!sent?.emailed };
    } catch (error) {
      log.warn?.(`[Security] Alert ${type} was not recorded: ${error.message}`);
      return { recorded: false };
    }
  }

  // Sign-in sessions: the first time the API sees a Supabase session, compare its
  // device with the ones this account used before. Known sessions are remembered in
  // memory so most requests cost nothing.
  const seen = new Set();
  async function sessionSeen(claims) {
    const sessionId = claims?.session_id;
    if (!claims?.uid || !sessionId || seen.has(sessionId)) return;
    if (seen.size > 5000) seen.clear();
    try {
      const info = lookupSession ? await lookupSession(sessionId).catch(() => null) : null;
      const device = describeDevice(info?.userAgent);
      const at = clock();
      const isNew = await db().runTransaction(async tx => {
        const ref = stateRef(claims.uid);
        const state = (await tx.get(ref)).data() || {};
        const sessions = Array.isArray(state.sessions) ? state.sessions : [];
        if (sessions.includes(sessionId)) return false;
        const devices = Array.isArray(state.devices) ? state.devices : [];
        const known = devices.find(entry => entry.key === device.key);
        const nextDevices = known
          ? devices.map(entry => entry.key === device.key ? { ...entry, lastSeen: at.toISOString(), lastIp: info?.ip || entry.lastIp || null } : entry)
          : [...devices, { key: device.key, label: device.label, firstSeen: at.toISOString(), lastSeen: at.toISOString(), lastIp: info?.ip || null }].slice(-MAX_DEVICES);
        tx.set(ref, { ...state, userId: claims.uid, sessions: [...sessions, sessionId].slice(-MAX_SESSIONS), devices: nextDevices });
        // The very first device of an account is its signup, not a surprise.
        return !known && devices.length > 0;
      });
      seen.add(sessionId);
      if (isNew) await record({ userId: claims.uid, email: claims.email, type: 'new_device', ip: info?.ip || null, details: { device: device.label } });
    } catch (error) {
      log.warn?.(`[Security] Session check failed: ${error.message}`);
    }
  }

  // A wrong password reported by the login page. Counted per account; the reply never
  // says whether the address has an account.
  async function failedLogin({ userId, email, ip }) {
    if (!userId) return;
    const at = clock();
    const attempts = await db().runTransaction(async tx => {
      const ref = stateRef(userId);
      const state = (await tx.get(ref)).data() || {};
      const recent = (Array.isArray(state.failedLogins) ? state.failedLogins : [])
        .filter(time => at.getTime() - Date.parse(time) < FAILED_LOGIN_WINDOW_MS);
      const failedLogins = [...recent, at.toISOString()].slice(-20);
      tx.set(ref, { ...state, userId, failedLogins });
      return failedLogins.length;
    });
    if (attempts >= FAILED_LOGIN_THRESHOLD) await record({ userId, email, type: 'failed_logins', ip, details: { attempts } });
  }

  async function recentEvents(userId, max = 20) {
    const snapshot = await db().collection(EVENTS_COLLECTION).where('userId', '==', userId).orderBy('createdAt', 'desc').limit(max).get();
    return snapshot.docs.map(doc => {
      const data = doc.data();
      const created = data.createdAt?.toDate ? data.createdAt.toDate() : new Date(data.createdAt);
      return { id: doc.id, type: data.type, severity: data.severity, title: data.title, ip: data.ip || null, device: data.device || null,
        createdAt: Number.isFinite(created?.getTime()) ? created.toISOString() : null };
    });
  }

  return { record, sessionSeen, failedLogin, recentEvents };
}

// Shared instance for the API (email + bell through the customer notifier).
let shared;
export async function getSecurityAlerts() {
  if (shared) return shared;
  const [{ getDataStore }, { createCustomerNotifier }, { getAuth }] = await Promise.all([
    import('../database/data-store.js'), import('./customer-notify.js'), import('./supabase-auth.js')]);
  shared = createSecurityAlerts({ getDb: () => getDataStore(), notifier: createCustomerNotifier(),
    lookupSession: sessionId => getAuth().sessionInfo(sessionId) });
  return shared;
}
