// Sign-in for the API, backed by Supabase Auth. It offers the small part of the
// Small server auth interface this codebase uses (verifyIdToken, getUserByEmail,
// createUser, updateUser, deleteUser, revokeRefreshTokens) with the same results and
// the same error codes, so routes only change where getAuth() comes from.
//
// Account ids: an account carried over from the old system keeps its old id in
// app_metadata.legacy_uid, so every record filed under it (users/{uid}, API keys,
// history) stays attached. New accounts use their Supabase id.
//
// Configuration: SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY (checking sign-in tokens),
// SUPABASE_SECRET_KEY (account changes) and SUPABASE_DB_URL (look-ups by email or
// id and signing out everywhere, which the admin API does not offer).
import pg from 'pg';

const authError = (code, message) => Object.assign(new Error(message), { code });
const TOKEN_CACHE_MS = 30000, TOKEN_CACHE_MAX = 1000;

export const appUid = user => user?.app_metadata?.legacy_uid || user?.id;
function account(user) {
  return { uid: appUid(user), supabaseId: user.id, email: user.email || '', emailVerified: !!user.email_confirmed_at,
    disabled: !!(user.banned_until && Date.parse(user.banned_until) > Date.now()),
    mfaEnrolled: Array.isArray(user.factors) && user.factors.some(factor => factor?.status === 'verified') };
}

// The assurance level and sign-in methods inside a token Supabase has already accepted.
// Only read after Supabase checked the signature, so decoding without checking is safe here.
export function tokenAssurance(token) {
  try {
    const payload = JSON.parse(Buffer.from(String(token).split('.')[1] || '', 'base64url').toString('utf8'));
    const amr = Array.isArray(payload?.amr) ? payload.amr.filter(entry => entry && typeof entry.method === 'string')
      .map(entry => ({ method: entry.method, timestamp: Number(entry.timestamp) || 0 })) : [];
    const sessionId = typeof payload?.session_id === 'string' && /^[0-9a-f-]{36}$/iu.test(payload.session_id) ? payload.session_id : null;
    return { aal: payload?.aal === 'aal2' ? 'aal2' : 'aal1', amr, sessionId };
  } catch {
    return { aal: 'aal1', amr: [], sessionId: null };
  }
}

export const MFA_REQUIRED = 'auth/mfa-required';
export const MFA_ENROLLMENT_REQUIRED = 'auth/mfa-enrollment-required';

// onVerified(claims) runs once per newly checked token (security alerts: new devices);
// it is bounded in time and its failures are ignored.
export function createSupabaseAuth({ url, publishableKey, secretKey, query, findProfileByEmail, mfaRequiredFor = async () => false,
  emailSecondFactor = async () => false,
  onVerified = null, request = globalThis.fetch, now = () => Date.now() }) {
  const base = String(url || '').replace(/\/+$/u, '');
  const configured = () => {
    if (!base || !publishableKey || !secretKey) throw authError('auth/internal-error', 'Supabase Auth is not configured.');
  };
  const call = async (path, { method = 'GET', key = secretKey, token, body } = {}) => {
    configured();
    // New-style keys go on the apikey header only; a user's own token on Authorization.
    const headers = { apikey: key, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) };
    const response = await request(`${base}/auth/v1${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000) });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    return { status: response.status, data };
  };
  const failure = (status, data) => {
    const reason = `${data?.error_code || data?.code || ''} ${data?.msg || data?.message || data?.error_description || ''}`;
    if (status === 404 || /user_not_found/u.test(reason)) return authError('auth/user-not-found', 'No account for this user.');
    if (/email_exists|already been registered|already registered/iu.test(reason)) return authError('auth/email-already-exists', 'This email is already registered.');
    if (/weak_password|password/iu.test(reason) && status === 422) return authError('auth/invalid-password', 'That password cannot be used.');
    return authError('auth/internal-error', `Supabase Auth request failed (${status}).`);
  };

  // Look-ups by email or app id read Supabase's own user table.
  const columns = `id::text as id, email, email_confirmed_at, banned_until, raw_app_meta_data as app_metadata`;
  const findByEmail = async email => (await query(`select ${columns} from auth.users
      where lower(email) = lower($1) and deleted_at is null limit 1`, [String(email || '')])).rows[0] || null;
  const findByUid = async uid => (await query(`select ${columns} from auth.users
      where (raw_app_meta_data->>'legacy_uid' = $1 or id::text = $1) and deleted_at is null
      order by (raw_app_meta_data->>'legacy_uid' = $1) desc limit 1`, [String(uid || '')])).rows[0] || null;
  const requireUser = async uid => {
    const user = await findByUid(uid);
    if (!user) throw authError('auth/user-not-found', 'No account for this user.');
    return user;
  };

  const cache = new Map();
  // The second argument is an options object; a boolean (the old "check revoked" flag)
  // is ignored because Supabase always checks that the session was not signed out.
  // allowPendingMfa: accept a password-only session of an enrolled account. Only the
  // recovery-code endpoint uses it, so it can switch MFA off for someone who lost the app.
  async function verifyIdToken(token, options = {}) {
    const { allowPendingMfa = false } = options && typeof options === 'object' ? options : {};
    if (typeof token !== 'string' || !token || token.length > 8192) throw authError('auth/argument-error', 'Invalid sign-in token.');
    const hit = cache.get(token);
    let claims = hit && hit.until > now() ? hit.claims : null;
    if (!claims) {
      // Supabase checks the signature, expiry and that the session was not signed out.
      const { status, data } = await call('/user', { key: publishableKey, token });
      if (status !== 200 || !data?.id) throw authError('auth/id-token-revoked', 'Invalid or expired session.');
      const user = account(data);
      if (user.disabled) throw authError('auth/user-disabled', 'This account is disabled.');
      const { aal, amr, sessionId } = tokenAssurance(token);
      claims = { uid: user.uid, sub: user.uid, email: user.email, email_verified: user.emailVerified, supabase_id: user.supabaseId,
        aal, amr, session_id: sessionId, mfa_enrolled: user.mfaEnrolled, mfa_required: false };
      claims.mfa_required = !!await mfaRequiredFor(claims);
      if (cache.size >= TOKEN_CACHE_MAX) cache.clear();
      cache.set(token, { claims, until: now() + TOKEN_CACHE_MS });
      if (onVerified) {
        let timer;
        await Promise.race([Promise.resolve().then(() => onVerified(claims)).catch(() => {}),
          new Promise(resolve => { timer = setTimeout(resolve, 2000); })]);
        clearTimeout(timer);
      }
    }
    if (!allowPendingMfa) {
      if (claims.mfa_enrolled && claims.aal !== 'aal2') throw authError(MFA_REQUIRED, 'Enter the code from your authenticator app to continue.');
      // An admin without an authenticator app confirms each sign-in with an emailed code
      // (services/mfa-email.js); the confirmation belongs to this sign-in session only.
      if (claims.mfa_required && !claims.mfa_enrolled && !(claims.email_mfa ||= !!await emailSecondFactor(claims))) {
        throw authError(MFA_ENROLLMENT_REQUIRED, 'This account must confirm sign-in with a code.');
      }
    }
    return claims;
  }

  // The account's authenticator factors (admin API), and removing all of them: used when
  // a person signs in with a recovery code because they lost their authenticator app.
  async function listFactors(uid) {
    const user = await requireUser(uid);
    const { status, data } = await call(`/admin/users/${user.id}/factors`);
    if (status !== 200) throw failure(status, data);
    return Array.isArray(data) ? data : [];
  }
  async function deleteAllFactors(uid) {
    const user = await requireUser(uid);
    for (const factor of await listFactors(uid)) {
      const { status, data } = await call(`/admin/users/${user.id}/factors/${encodeURIComponent(factor.id)}`, { method: 'DELETE' });
      if (status !== 200 && status !== 204 && status !== 404) throw failure(status, data);
    }
    for (const [token, entry] of cache) if (entry.claims.supabase_id === user.id) cache.delete(token);
  }

  async function createUser({ email, password, emailVerified = false, uid }) {
    const { status, data } = await call('/admin/users', { method: 'POST', body: { email, ...(password ? { password } : {}),
      email_confirm: !!emailVerified, ...(uid ? { app_metadata: { legacy_uid: uid } } : {}) } });
    if (status !== 200 && status !== 201) throw failure(status, data);
    return account(data);
  }

  // A person with a profile from before the move to Supabase has no Supabase account
  // yet. Looking them up by email creates it (email confirmed, no password); they set a
  // password with the "Forgot password" code, which is how every existing user moves.
  async function getUserByEmail(email) {
    const found = await findByEmail(email);
    if (found) return account(found);
    const profile = findProfileByEmail ? await findProfileByEmail(email) : null;
    if (!profile) throw authError('auth/user-not-found', 'No account for this email.');
    try { return await createUser({ email: profile.email || email, emailVerified: true, uid: profile.uid }); }
    catch (error) {
      if (error.code !== 'auth/email-already-exists') throw error;
      return account(await findByEmail(email));
    }
  }

  async function updateUser(uid, { password, emailVerified } = {}) {
    const user = await requireUser(uid);
    const body = { ...(password !== undefined ? { password } : {}), ...(emailVerified ? { email_confirm: true } : {}) };
    const { status, data } = await call(`/admin/users/${user.id}`, { method: 'PUT', body });
    if (status !== 200) throw failure(status, data);
    return account(data);
  }

  async function deleteUser(uid) {
    const user = await requireUser(uid);
    const { status, data } = await call(`/admin/users/${user.id}`, { method: 'DELETE' });
    if (status !== 200 && status !== 204) throw failure(status, data);
    for (const [token, entry] of cache) if (entry.claims.supabase_id === user.id) cache.delete(token);
  }

  // Signs the account out everywhere: its sessions (and their refresh tokens) are removed.
  async function revokeRefreshTokens(uid) {
    const user = await requireUser(uid);
    await query('delete from auth.sessions where user_id = $1::uuid', [user.id]);
    for (const [token, entry] of cache) if (entry.claims.supabase_id === user.id) cache.delete(token);
  }

  // Look-up without the carry-over side effect of getUserByEmail: null when there is no account.
  async function findUserByEmail(email) {
    const found = await findByEmail(email);
    return found ? account(found) : null;
  }

  // Where a sign-in session was created (Supabase records the client's IP and browser).
  async function sessionInfo(sessionId) {
    if (typeof sessionId !== 'string' || !/^[0-9a-f-]{36}$/iu.test(sessionId)) return null;
    const { rows } = await query('select host(ip) as ip, user_agent from auth.sessions where id = $1::uuid limit 1', [sessionId]);
    return rows[0] ? { ip: rows[0].ip || null, userAgent: rows[0].user_agent || null } : null;
  }

  return { verifyIdToken, getUserByEmail, findUserByEmail, sessionInfo, createUser, updateUser, deleteUser, revokeRefreshTokens, listFactors, deleteAllFactors };
}

// One shared instance for the API, configured from the environment on first use.
let shared, pool;
export function getAuth() {
  if (shared) return shared;
  const query = (text, params) => {
    if (!process.env.SUPABASE_DB_URL) throw authError('auth/internal-error', 'SUPABASE_DB_URL is required for sign-in.');
    pool ||= new pg.Pool({ connectionString: process.env.SUPABASE_DB_URL, max: 3,
      ssl: /localhost|127\.0\.0\.1|host=\//u.test(process.env.SUPABASE_DB_URL) ? false : { rejectUnauthorized: false } });
    return pool.query(text, params);
  };
  shared = createSupabaseAuth({
    url: process.env.SUPABASE_URL, publishableKey: process.env.SUPABASE_PUBLISHABLE_KEY, secretKey: process.env.SUPABASE_SECRET_KEY,
    query,
    // New sign-in sessions are compared with the account's known devices (security alerts).
    onVerified: async claims => (await import('./security-alerts.js').then(module => module.getSecurityAlerts())).sessionSeen(claims),
    // Admin accounts must use two-factor sign-in unless ADMIN_MFA_REQUIRED=false.
    mfaRequiredFor: async claims => {
      if (String(process.env.ADMIN_MFA_REQUIRED ?? 'true').trim().toLowerCase() === 'false') return false;
      const { rows } = await query(`select lower(trim(data->>'role')) as role from public.users where id = $1 limit 1`, [claims.uid]);
      return rows[0]?.role === 'admin';
    },
    // Sign-in sessions confirmed with an emailed code (services/mfa-email.js).
    emailSecondFactor: async claims => {
      if (!claims.session_id) return false;
      const { rows } = await query(`select data from public.mfa_email_codes where id = $1 limit 1`, [claims.session_id]);
      const { emailConfirmedSession } = await import('./mfa-email.js');
      return emailConfirmedSession(rows[0]?.data, { uid: claims.uid, sessionId: claims.session_id });
    },
    findProfileByEmail: async email => {
      const normalized = String(email || '').trim().toLowerCase();
      // Older profiles may store the address with capitals, so compare without case.
      const { rows } = await query(`select id, data->>'email' as email from public.users
          where lower(trim(data->>'email')) = $1 limit 2`, [normalized]);
      // Two profiles on one address cannot be told apart safely: neither is moved.
      if (rows.length !== 1) return null;
      return { uid: rows[0].id, email: normalized };
    },
  });
  return shared;
}
