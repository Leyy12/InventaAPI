import express from 'express';
import { getAuth } from '../services/supabase-auth.js';
import { getDataStore } from '../database/data-store.js';
import { createIpRateLimiter } from '../services/rate-limit-client-ip.js';
import { createEmailSender } from '../services/email-delivery.js';
import { createEmailVerificationHandlers, createPasswordResetHandlers } from '../services/email-verification.js';
import { createMfaRecoveryHandlers } from '../services/mfa-recovery.js';
import { createMfaEmailHandlers } from '../services/mfa-email.js';
import { getSecurityAlerts } from '../services/security-alerts.js';
import { createSecurityHandlers } from '../services/security-routes.js';
import { AUTH_EMAIL_IP_LIMIT, MFA_RECOVER_IP_LIMIT, FAILED_LOGIN_REPORT_IP_LIMIT } from '../functions/system-limits.mjs';
import { allowFields } from '../services/response-format.js';
import { requireRecentMfa } from '../services/mfa-step-up.js';

// Sign-in accounts live in Supabase Auth (services/supabase-auth.js).

const router = express.Router();

// Signup email verification and password reset codes. Auth calls stay lazy so
// loading routes never contacts Supabase.
const sendEmail = createEmailSender();
const accountByEmail = email => getAuth().getUserByEmail(email).catch(error => {
  if (error?.code === 'auth/user-not-found') return null;
  throw error;
});
// An Auth identity without a users/{uid} profile is a signup that never finished
// (every completed account, admins included, has a profile).
const profileExists = async uid => (await getDataStore().collection('users').doc(uid).get()).exists;
const verification = createEmailVerificationHandlers({
  getDb: () => getDataStore(),
  emailRegistered: async email => {
    const account = await accountByEmail(email);
    return !!account && await profileExists(account.uid);
  },
  removeIncompleteAccount: async email => {
    const account = await accountByEmail(email);
    if (!account) return true;
    if (await profileExists(account.uid)) return false;
    await getAuth().deleteUser(account.uid).catch(error => { if (error?.code !== 'auth/user-not-found') throw error; });
    return true;
  },
  verifyIdToken: (token, revoked) => getAuth().verifyIdToken(token, revoked),
  markEmailVerified: uid => getAuth().updateUser(uid, { emailVerified: true }),
  createAccount: ({ email, password }) => getAuth().createUser({ email, password, emailVerified: true }),
  sendEmail,
});
const passwordReset = createPasswordResetHandlers({
  getDb: () => getDataStore(),
  findAccount: async email => {
    const account = await accountByEmail(email);
    return account && !account.disabled ? account.uid : null;
  },
  // Entering the emailed code also proves the address belongs to the account holder.
  setPassword: async (uid, password) => {
    const result = await getAuth().updateUser(uid, { password, emailVerified: true });
    await getSecurityAlerts().then(alerts => alerts.record({ userId: uid, type: 'password_changed' })).catch(() => {});
    return result;
  },
  revokeSessions: uid => getAuth().revokeRefreshTokens(uid),
  sendEmail,
});
// Process-local per-IP bound on outbound email, shared by both code types, on top of
// the per-address limits in the database.
const { verifyClientIp, limiter } = createIpRateLimiter({ ...AUTH_EMAIL_IP_LIMIT,
  message: 'Too many verification emails were requested from this network. Please try again in 15 minutes.' });
router.post('/email-verification/send', allowFields(['email']), verifyClientIp, limiter, verification.send);
router.post('/email-verification/verify', allowFields(['email', 'code']), verification.verify);
router.post('/email-verification/confirm', allowFields(['verificationToken']), verification.confirm);
router.post('/email-verification/reclaim', allowFields(['email', 'verificationToken']), verification.reclaim);
router.post('/email-verification/register', allowFields(['email', 'password', 'verificationToken']), verification.register);
router.post('/password-reset/send', allowFields(['email']), verifyClientIp, limiter, passwordReset.send);
router.post('/password-reset/confirm', allowFields(['email', 'code', 'password']), passwordReset.confirm);

// Two-factor sign-in recovery codes (the authenticator itself is enrolled with Supabase Auth).
const mfaRecovery = createMfaRecoveryHandlers({ getDb: () => getDataStore(), auth: () => getAuth(), alerts: getSecurityAlerts });
const recoverLimits = createIpRateLimiter({ ...MFA_RECOVER_IP_LIMIT,
  message: 'Too many recovery attempts from this network. Please try again in 15 minutes.' });
router.get('/mfa/recovery-codes', mfaRecovery.status);
router.post('/mfa/recovery-codes', allowFields([]),
  requireRecentMfa({ verifyIdToken: token => getAuth().verifyIdToken(token) }), mfaRecovery.generate);
router.delete('/mfa/recovery-codes', mfaRecovery.remove);
router.post('/mfa/recover', allowFields(['code']), recoverLimits.verifyClientIp, recoverLimits.limiter, mfaRecovery.recover);

// Admin sign-in confirmed with an emailed code instead of an authenticator app.
const mfaEmail = createMfaEmailHandlers({ getDb: () => getDataStore(), auth: () => getAuth(), sendEmail });
router.post('/mfa/email/send', allowFields([]), verifyClientIp, limiter, mfaEmail.send);
router.post('/mfa/email/verify', allowFields(['code']), recoverLimits.verifyClientIp, recoverLimits.limiter, mfaEmail.verify);

// Security alerts: wrong passwords reported by the login pages, the account's security
// log, and signing out on every device.
const security = createSecurityHandlers({ auth: () => getAuth(), alerts: getSecurityAlerts });
const failedLoginLimits = createIpRateLimiter({ ...FAILED_LOGIN_REPORT_IP_LIMIT,
  message: 'Too many sign-in reports from this network. Please try again later.' });
router.post('/security/failed-login', allowFields(['email']), failedLoginLimits.verifyClientIp, failedLoginLimits.limiter, security.failedLogin);
router.get('/security/events', security.events);
router.post('/security/sign-out-everywhere', allowFields([]), security.signOutEverywhere);

export default router;
