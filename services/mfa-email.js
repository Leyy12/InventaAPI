// Email sign-in codes: the admin second step without an authenticator app.
//
// Admin accounts must prove a second factor after the password. They can use an
// authenticator app (Supabase TOTP, aal2) or, if they have not set one up, a
// 6-digit code sent to the account's own email address. A correct code marks the
// current Supabase sign-in session as confirmed: every API request on that session
// is then accepted, and a new sign-in needs a new code. Only a SHA-256 hash of the
// code is stored, bound to the session; a code expires after 10 minutes and allows
// 5 tries.
//
//   POST /api/v1/auth/mfa/email/send            email a code for this sign-in
//   POST /api/v1/auth/mfa/email/verify { code }  confirm this sign-in with the code
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';

export const EMAIL_CODE_COLLECTION = 'mfa_email_codes';
export const EMAIL_CODE_TTL_MS = 10 * 60 * 1000;
export const EMAIL_CODE_RESEND_MS = 60 * 1000;
export const EMAIL_CODE_MAX_SENDS = 5;
export const EMAIL_CODE_MAX_TRIES = 5;

export const hashEmailCode = (sessionId, code) => createHash('sha256')
  .update(`inventa-mfa-email:${sessionId}:${String(code)}`).digest('hex');

function sameHash(a, b) {
  const left = Buffer.from(String(a || ''), 'hex'), right = Buffer.from(String(b || ''), 'hex');
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

/** True when this sign-in session was confirmed with an email code. */
export function emailConfirmedSession(data, { uid, sessionId }) {
  return !!data && !!sessionId && data.userId === uid && data.sessionId === sessionId && typeof data.verifiedAt === 'string';
}

class MfaEmailError extends Error {
  constructor(status, code, message, extra = {}) { super(message); Object.assign(this, { status, code, extra }); }
}

const mask = email => String(email || '').replace(/^(.)[^@]*(@.*)$/u, (_, first, domain) => `${first}•••${domain}`);

export function createMfaEmailHandlers({ getDb, auth, sendEmail, clock = () => new Date(), random = randomInt }) {
  const send = (res, error) => {
    if (error instanceof MfaEmailError) return res.status(error.status).json({ success: false, code: error.code, error: error.message, ...error.extra });
    console.error('[mfa-email] Failed:', error?.message);
    return res.status(503).json({ success: false, code: 'UNAVAILABLE', error: 'Email codes are unavailable right now. Please try again.' });
  };
  // The password was checked (a password-only session); only accounts that must use a
  // second factor and have no authenticator app use email codes.
  const actor = async req => {
    const token = /^Bearer (\S+)$/u.exec(req.headers?.authorization || '')?.[1];
    if (!token) throw new MfaEmailError(401, 'AUTH_REQUIRED', 'Sign in first.');
    let claims;
    try { claims = await auth().verifyIdToken(token, { allowPendingMfa: true }); }
    catch { throw new MfaEmailError(401, 'AUTH_INVALID', 'Please sign in again.'); }
    if (!claims.mfa_required || claims.mfa_enrolled) throw new MfaEmailError(409, 'EMAIL_CODE_NOT_AVAILABLE', 'Email codes are not used for this account.');
    if (!claims.session_id || !claims.email) throw new MfaEmailError(401, 'AUTH_INVALID', 'Please sign in again.');
    return claims;
  };
  const ref = sessionId => getDb().collection(EMAIL_CODE_COLLECTION).doc(sessionId);
  const audit = (claims, action, details) => getDb().collection('audit_logs')
    .add({ action, userId: claims.uid, userEmail: claims.email || null, details, timestamp: clock() }).catch(() => {});

  const sendCode = async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const claims = await actor(req);
      const now = clock();
      const code = String(random(1000000)).padStart(6, '0');
      const outcome = await getDb().runTransaction(async tx => {
        const doc = ref(claims.session_id);
        const data = (await tx.get(doc)).data() || null;
        if (emailConfirmedSession(data, { uid: claims.uid, sessionId: claims.session_id })) return { confirmed: true };
        const sends = data?.userId === claims.uid ? Number(data.sends) || 0 : 0;
        const last = data?.userId === claims.uid ? Date.parse(data.sentAt) || 0 : 0;
        if (now.getTime() - last < EMAIL_CODE_RESEND_MS) return { wait: Math.ceil((last + EMAIL_CODE_RESEND_MS - now.getTime()) / 1000) };
        if (sends >= EMAIL_CODE_MAX_SENDS) return { limit: true };
        tx.set(doc, { userId: claims.uid, sessionId: claims.session_id, hash: hashEmailCode(claims.session_id, code),
          sentAt: now.toISOString(), expiresAt: new Date(now.getTime() + EMAIL_CODE_TTL_MS).toISOString(),
          sends: sends + 1, tries: 0, verifiedAt: null });
        return { sent: true };
      });
      if (outcome.confirmed) return res.json({ success: true, confirmed: true });
      if (outcome.wait) throw new MfaEmailError(429, 'EMAIL_CODE_WAIT', `Wait ${outcome.wait} seconds before asking for another code.`, { retryAfterSeconds: outcome.wait });
      if (outcome.limit) throw new MfaEmailError(429, 'EMAIL_CODE_LIMIT', 'Too many codes for this sign-in. Sign in again to get a new code.');
      await sendEmail({ to: claims.email, subject: 'Your InventaAPI admin sign-in code',
        text: `Your InventaAPI admin sign-in code is ${code}\n\nIt expires in 10 minutes. If you did not just sign in, change your password now.`,
        html: `<p>Your InventaAPI admin sign-in code is</p><p style="font-size:28px;font-weight:bold;letter-spacing:6px">${code}</p>`
          + '<p>It expires in 10 minutes. If you did not just sign in, change your password now.</p>' });
      await audit(claims, 'MFA Email Code Sent', `Sign-in code sent to ${mask(claims.email)}`);
      return res.json({ success: true, sentTo: mask(claims.email), expiresInMinutes: EMAIL_CODE_TTL_MS / 60000 });
    } catch (error) { return send(res, error); }
  };

  const verifyCode = async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const claims = await actor(req);
      const code = String(req.body?.code ?? '').replace(/\s+/gu, '');
      if (!/^\d{6}$/u.test(code)) throw new MfaEmailError(400, 'CODE_INVALID', 'Enter the 6-digit code from the email.');
      const now = clock();
      const outcome = await getDb().runTransaction(async tx => {
        const doc = ref(claims.session_id);
        const data = (await tx.get(doc)).data() || null;
        if (emailConfirmedSession(data, { uid: claims.uid, sessionId: claims.session_id })) return { ok: true };
        if (!data || data.userId !== claims.uid || !data.hash) return { missing: true };
        if (Date.parse(data.expiresAt) <= now.getTime()) return { expired: true };
        if ((Number(data.tries) || 0) >= EMAIL_CODE_MAX_TRIES) return { locked: true };
        if (!sameHash(data.hash, hashEmailCode(claims.session_id, code))) {
          const tries = (Number(data.tries) || 0) + 1;
          tx.set(doc, { ...data, tries });
          return { wrong: true, left: EMAIL_CODE_MAX_TRIES - tries };
        }
        tx.set(doc, { ...data, hash: null, tries: 0, verifiedAt: now.toISOString() });
        return { ok: true };
      });
      if (outcome.missing || outcome.expired) throw new MfaEmailError(400, 'CODE_EXPIRED', 'This code has expired. Send a new code.');
      if (outcome.locked || outcome.left === 0) throw new MfaEmailError(429, 'TOO_MANY_ATTEMPTS', 'Too many wrong codes. Send a new code.');
      if (outcome.wrong) throw new MfaEmailError(400, 'CODE_INVALID', `That code is not right. ${outcome.left} tries left.`);
      await audit(claims, 'MFA Email Code Verified', 'Admin sign-in confirmed with an email code');
      return res.json({ success: true, confirmed: true });
    } catch (error) { return send(res, error); }
  };

  return { send: sendCode, verify: verifyCode };
}
