// Two-factor sign-in recovery codes.
//
// People turn on two-factor sign-in (an authenticator app, TOTP) with Supabase Auth
// from the dashboard. Recovery codes are this API's part: ten one-time codes, shown
// once, so someone who lost their phone can still get in. Entering one (after the
// password) removes the account's authenticator factors, so the person signs in with
// the password only and sets the app up again. Only SHA-256 hashes are stored.
//
//   GET    /api/v1/auth/mfa/recovery-codes   how many codes are left
//   POST   /api/v1/auth/mfa/recovery-codes   new set of codes (old ones stop working)
//   DELETE /api/v1/auth/mfa/recovery-codes   remove the codes (after turning MFA off)
//   POST   /api/v1/auth/mfa/recover { code } use a code instead of the authenticator
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { trustedRateLimitIp } from './rate-limit-client-ip.js';
import { MFA_RECOVERY_MAX_FAILED, MFA_RECOVERY_LOCK_MS } from '../functions/system-limits.mjs';

export const RECOVERY_COLLECTION = 'mfa_recovery_codes';
export const RECOVERY_CODE_COUNT = 10;
export const MAX_FAILED_ATTEMPTS = MFA_RECOVERY_MAX_FAILED;
export const LOCK_MS = MFA_RECOVERY_LOCK_MS;
// No 0/O, 1/I/L: codes are typed from paper.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export class MfaRecoveryError extends Error {
  constructor(status, code, message, extra = {}) { super(message); Object.assign(this, { status, code, extra }); }
}

export function generateRecoveryCode(random = randomInt) {
  const chars = Array.from({ length: 10 }, () => ALPHABET[random(ALPHABET.length)]);
  return `${chars.slice(0, 5).join('')}-${chars.slice(5).join('')}`;
}
// Spaces, dashes and letter case do not matter when a code is typed back.
export function normalizeRecoveryCode(value) {
  return typeof value === 'string' ? value.toUpperCase().replace(/[\s-]+/gu, '') : '';
}
export const hashRecoveryCode = code => createHash('sha256').update(`inventa-mfa-recovery:${normalizeRecoveryCode(code)}`).digest('hex');

function sameHash(a, b) {
  const left = Buffer.from(String(a), 'hex'), right = Buffer.from(String(b), 'hex');
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

function bearer(req) {
  const token = /^Bearer (\S+)$/u.exec(req.headers?.authorization || '')?.[1];
  if (!token) throw new MfaRecoveryError(401, 'AUTH_REQUIRED', 'Sign in first.');
  return token;
}

function send(res, error) {
  if (error instanceof MfaRecoveryError) return res.status(error.status).json({ success: false, code: error.code, error: error.message, ...error.extra });
  console.error('[mfa-recovery] Failed:', error?.message);
  return res.status(503).json({ success: false, code: 'UNAVAILABLE', error: 'Two-factor recovery is unavailable right now. Please try again.' });
}

// alerts: optional () => security alerts (services/security-alerts.js) for owner emails.
export function createMfaRecoveryHandlers({ getDb, auth, clock = () => new Date(), random = randomInt, alerts = null,
  clientIp = trustedRateLimitIp }) {
  const alert = async (req, user, type) => {
    try { await (await alerts?.())?.record({ userId: user.uid, email: user.email, type, ip: clientIp(req) || null, userAgent: req.headers?.['user-agent'] }); }
    catch { /* alerts are best effort */ }
  };
  // Normal sign-in check: an enrolled account must already have entered its code (aal2).
  const actor = async req => {
    const token = bearer(req);
    try { return await auth().verifyIdToken(token); }
    catch (error) {
      if (error?.code === 'auth/mfa-required') throw new MfaRecoveryError(401, 'MFA_REQUIRED', error.message);
      throw new MfaRecoveryError(401, 'AUTH_INVALID', 'Please sign in again.');
    }
  };
  const ref = uid => getDb().collection(RECOVERY_COLLECTION).doc(uid);
  const audit = (uid, email, action, details) => getDb().collection('audit_logs')
    .add({ action, userId: uid, userEmail: email || null, details, timestamp: clock() }).catch(() => {});

  const status = async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const user = await actor(req);
      const data = (await ref(user.uid).get()).data() || {};
      const remaining = Array.isArray(data.hashes) ? data.hashes.filter(Boolean).length : 0;
      return res.json({ success: true, mfaEnrolled: !!user.mfa_enrolled, mfaRequired: !!user.mfa_required,
        remaining, createdAt: data.createdAt || null });
    } catch (error) { return send(res, error); }
  };

  const generate = async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const user = await actor(req);
      if (!user.mfa_enrolled) throw new MfaRecoveryError(409, 'MFA_NOT_ENABLED', 'Turn on two-factor sign-in before creating recovery codes.');
      const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => generateRecoveryCode(random));
      const createdAt = clock().toISOString();
      // The first set after setting up the authenticator means two-factor sign-in was just turned on.
      const firstSet = !(await ref(user.uid).get()).exists;
      await ref(user.uid).set({ userId: user.uid, hashes: codes.map(hashRecoveryCode), createdAt, failedAttempts: 0, lockedUntil: null });
      await audit(user.uid, user.email, 'MFA Recovery Codes Created', `${RECOVERY_CODE_COUNT} new recovery codes; earlier codes no longer work`);
      if (firstSet) await alert(req, user, 'mfa_enabled');
      return res.json({ success: true, codes, createdAt });
    } catch (error) { return send(res, error); }
  };

  const remove = async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const user = await actor(req);
      // Codes stay while the authenticator is on: they are the way back in.
      if (user.mfa_enrolled) throw new MfaRecoveryError(409, 'MFA_STILL_ENABLED', 'Turn off two-factor sign-in first.');
      await ref(user.uid).delete();
      await alert(req, user, 'mfa_disabled');
      return res.json({ success: true });
    } catch (error) { return send(res, error); }
  };

  const recover = async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const token = bearer(req);
      let user;
      // The password was already checked (this is a password-only session); the code replaces the app.
      try { user = await auth().verifyIdToken(token, { allowPendingMfa: true }); }
      catch { throw new MfaRecoveryError(401, 'AUTH_INVALID', 'Please sign in again.'); }
      if (!user.mfa_enrolled) throw new MfaRecoveryError(409, 'MFA_NOT_ENABLED', 'Two-factor sign-in is not on for this account.');
      const code = normalizeRecoveryCode(req.body?.code);
      if (code.length !== 10) throw new MfaRecoveryError(400, 'CODE_INVALID', 'Enter a 10-character recovery code.');
      const hash = hashRecoveryCode(code);
      const now = clock();
      const outcome = await getDb().runTransaction(async tx => {
        const doc = ref(user.uid);
        const data = (await tx.get(doc)).data() || {};
        if (data.lockedUntil && Date.parse(data.lockedUntil) > now.getTime()) return { locked: data.lockedUntil };
        const hashes = Array.isArray(data.hashes) ? data.hashes : [];
        const index = hashes.findIndex(stored => stored && sameHash(stored, hash));
        if (index < 0) {
          const failedAttempts = (Number(data.failedAttempts) || 0) + 1;
          const lockedUntil = failedAttempts >= MAX_FAILED_ATTEMPTS ? new Date(now.getTime() + LOCK_MS).toISOString() : null;
          tx.set(doc, { ...data, userId: user.uid, hashes, failedAttempts: lockedUntil ? 0 : failedAttempts, lockedUntil });
          return { wrong: true, locked: lockedUntil };
        }
        // Every code belongs to the authenticator that is about to be removed, so all go.
        tx.delete(doc);
        return { ok: true };
      });
      if (outcome.locked) {
        await audit(user.uid, user.email, 'MFA Recovery Locked', 'Too many wrong recovery codes');
        await alert(req, user, 'mfa_recovery_locked');
        throw new MfaRecoveryError(429, 'TOO_MANY_ATTEMPTS', 'Too many wrong codes. Try again in 15 minutes.', { lockedUntil: outcome.locked });
      }
      if (outcome.wrong) throw new MfaRecoveryError(400, 'CODE_INVALID', 'That recovery code is not valid or was already used.');
      await auth().deleteAllFactors(user.uid);
      await audit(user.uid, user.email, 'MFA Recovery Used', 'Signed in with a recovery code; two-factor sign-in was turned off');
      await alert(req, user, 'mfa_recovery_used');
      return res.json({ success: true, mfaDisabled: true });
    } catch (error) { return send(res, error); }
  };

  return { status, generate, remove, recover };
}
