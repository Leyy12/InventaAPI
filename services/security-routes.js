// HTTP handlers for security alerts (mounted under /api/v1/auth/security).
//   POST /failed-login { email }   a wrong password, reported by the login pages
//   GET  /events                   the signed-in account's recent security events
//   POST /sign-out-everywhere      end every sign-in session of the account
import { trustedRateLimitIp } from './rate-limit-client-ip.js';

const validEmail = value => typeof value === 'string' && value.length <= 320 && /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/u.test(value.trim());

export function createSecurityHandlers({ auth, alerts, clientIp = trustedRateLimitIp, log = console }) {
  const signedIn = async (req, res) => {
    const token = /^Bearer (\S+)$/u.exec(req.headers?.authorization || '')?.[1];
    if (!token) { res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: 'Sign in first.' }); return null; }
    try { return await auth().verifyIdToken(token); }
    catch { res.status(401).json({ success: false, code: 'AUTH_INVALID', error: 'Please sign in again.' }); return null; }
  };

  // Always 204, so the reply never tells whether an address has an account.
  const failedLogin = async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const email = req.body?.email;
      if (validEmail(email)) {
        const account = await auth().findUserByEmail(email.trim());
        if (account && !account.disabled) {
          await (await alerts()).failedLogin({ userId: account.uid, email: account.email, ip: clientIp(req) || null });
        }
      }
    } catch (error) { log.warn?.(`[Security] Failed-login report not counted: ${error.message}`); }
    return res.status(204).end();
  };

  const events = async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const user = await signedIn(req, res);
    if (!user) return;
    try { return res.json({ success: true, events: await (await alerts()).recentEvents(user.uid) }); }
    catch (error) {
      log.warn?.(`[Security] Events unavailable: ${error.message}`);
      return res.status(503).json({ success: false, code: 'UNAVAILABLE', error: 'The security log is unavailable right now.' });
    }
  };

  const signOutEverywhere = async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const user = await signedIn(req, res);
    if (!user) return;
    try {
      await auth().revokeRefreshTokens(user.uid);
      await (await alerts()).record({ userId: user.uid, email: user.email, type: 'signed_out_everywhere',
        ip: clientIp(req) || null, userAgent: req.headers?.['user-agent'] });
      return res.json({ success: true });
    } catch (error) {
      log.warn?.(`[Security] Sign-out everywhere failed: ${error.message}`);
      return res.status(503).json({ success: false, code: 'UNAVAILABLE', error: 'Could not sign out other devices. Please try again.' });
    }
  };

  return { failedLogin, events, signOutEverywhere };
}
