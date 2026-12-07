// Asking for the authenticator code again before sensitive actions ("step-up").
//
// Signing in with the code makes a session aal2, and that lasts until the session ends.
// For the actions below, a stolen or unattended session is not enough: the code must
// have been entered in the last MFA_STEP_UP_MAX_AGE_MS. Supabase writes when each
// sign-in method was last used into the access token (`amr`, seconds since 1970), and
// entering the code again in the same session updates its time and gives a new token.
//
// Sensitive actions: create, replace and revoke an API key; start a plan checkout;
// delete the account; make new recovery codes. Accounts without two-factor sign-in
// are not asked (they have no code); their sign-in is checked as before.
import { MFA_STEP_UP_MAX_AGE_MS } from '../functions/system-limits.mjs';

export const MFA_REAUTH_REQUIRED = 'MFA_REAUTH_REQUIRED';
// Sign-in methods that prove the second factor.
const SECOND_FACTOR = new Set(['totp', 'mfa/totp', 'mfa/phone', 'mfa/webauthn']);

/** Milliseconds since 1970 when the second factor was last entered in this session, or 0. */
export function lastSecondFactorAt(claims) {
  const amr = Array.isArray(claims?.amr) ? claims.amr : [];
  return amr.reduce((latest, entry) => (entry && SECOND_FACTOR.has(entry.method) ? Math.max(latest, (Number(entry.timestamp) || 0) * 1000) : latest), 0);
}

/** True when this session may do a sensitive action now. */
export function hasRecentSecondFactor(claims, { now = Date.now(), maxAgeMs = MFA_STEP_UP_MAX_AGE_MS } = {}) {
  if (!claims?.mfa_enrolled) return true;
  const at = lastSecondFactorAt(claims);
  // A time a little in the future is clock difference between servers, not an attack.
  return at > 0 && now - at <= maxAgeMs && at - now <= 60000;
}

// Express middleware, placed before the route's own handler. A missing or invalid sign-in
// is left to the handler, so its usual 401/403 answer is unchanged.
export function requireRecentMfa({ verifyIdToken, now = () => Date.now(), maxAgeMs = MFA_STEP_UP_MAX_AGE_MS }) {
  return async (req, res, next) => {
    const match = /^Bearer\s+(\S+)$/iu.exec(String(req.headers?.authorization || ''));
    if (!match) return next();
    let claims;
    try { claims = await verifyIdToken(match[1]); } catch { return next(); }
    if (hasRecentSecondFactor(claims, { now: now(), maxAgeMs })) return next();
    const message = 'Enter the code from your authenticator app to confirm this action.';
    return res.status(403).json({ code: MFA_REAUTH_REQUIRED, error: message, message,
      maxAgeMinutes: Math.round(maxAgeMs / 60000) });
  };
}
