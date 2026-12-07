// Sign-in for the browser, backed by Supabase Auth. It offers the small part of the
// Small auth interface this app uses (auth.currentUser, onIdTokenChanged,
// signInWithEmailAndPassword, signOut, user.getIdToken) with the same error codes, so
// pages only change where they import it from.
//
// An account carried over from the old system keeps its old id (app_metadata.legacy_uid);
// user.uid reports it, so the profile and every record filed under it stay attached.
//
// Two-factor sign-in (MFA, an authenticator app): once a person has a verified factor,
// the password alone gives a session that is not signed in yet (assurance level aal1).
// auth.currentUser stays null and signInWithEmailAndPassword fails with
// "auth/multi-factor-auth-required" until verifyMfaCode (or a recovery code) finishes it.
import { createClient, type Session, type User as SupabaseUser } from "@supabase/supabase-js";

export interface User {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  displayName: string | null;
  getIdToken(forceRefresh?: boolean): Promise<string>;
}
type AuthError = Error & { code: string };
const authError = (code: string, message: string): AuthError => Object.assign(new Error(message), { code });

const url = process.env.NEXT_PUBLIC_SUPABASE_URL || "";
const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || "";
// Separate storage per app, so signing in to one app never signs in the other.
const STORAGE_KEY = "inventa-admin-auth";
export const supabase = createClient(url || "https://unconfigured.invalid", publishableKey || "unconfigured", {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: STORAGE_KEY },
});

async function currentToken(forceRefresh = false): Promise<string> {
  const { data, error } = forceRefresh ? await supabase.auth.refreshSession() : await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (error || !token) throw authError("auth/user-token-expired", "Your session has ended. Please sign in again.");
  return token;
}
function toUser(user: SupabaseUser | null | undefined): User | null {
  if (!user) return null;
  return {
    uid: (user.app_metadata?.legacy_uid as string | undefined) || user.id,
    email: user.email ?? null,
    emailVerified: !!user.email_confirmed_at,
    displayName: (user.user_metadata?.full_name as string | undefined) ?? null,
    getIdToken: currentToken,
  };
}

function tokenAal(token: string | undefined): "aal1" | "aal2" {
  try {
    const part = (token || "").split(".")[1] || "";
    const json = JSON.parse(atob(part.replace(/-/gu, "+").replace(/_/gu, "/").padEnd(Math.ceil(part.length / 4) * 4, "=")));
    return json?.aal === "aal2" ? "aal2" : "aal1";
  } catch { return "aal1"; }
}
const hasVerifiedFactor = (user: SupabaseUser | null | undefined) => !!user?.factors?.some(factor => factor.status === "verified");
/** True while the password was accepted but the authenticator code was not entered yet. */
export function mfaPending(session: Session | null | undefined): boolean {
  return !!session && hasVerifiedFactor(session.user) && tokenAal(session.access_token) !== "aal2";
}
const sessionUser = (session: Session | null | undefined) => (session && !mfaPending(session) ? toUser(session.user) : null);

let ready: Promise<void> | null = null;
export const auth = {
  currentUser: null as User | null,
  /** Resolves once the stored session (if any) has been read. */
  authStateReady(): Promise<void> {
    ready ||= supabase.auth.getSession().then(({ data }) => { auth.currentUser = sessionUser(data.session); }, () => {});
    return ready;
  },
  signOut: () => signOut(auth),
};
if (typeof window !== "undefined") void auth.authStateReady();
export type Auth = typeof auth;

/** Calls next with the signed-in user (or null) now and whenever a different person signs in or out. */
export function onIdTokenChanged(_auth: Auth, next: (user: User | null) => void, error?: (error: Error) => void): () => void {
  // Supabase repeats SIGNED_IN / TOKEN_REFRESHED whenever the tab regains focus. Passing
  // those on made the apps re-check the account and swap the page for a loading screen,
  // losing open windows (for example a running CSV import). Same person: no event.
  let last: string | null | undefined;
  const { data } = supabase.auth.onAuthStateChange((_event, session: Session | null) => {
    try {
      auth.currentUser = sessionUser(session);
      const key = auth.currentUser ? auth.currentUser.uid : null;
      if (key === last) return;
      last = key;
      next(auth.currentUser);
    }
    catch (cause) { error?.(cause instanceof Error ? cause : new Error("Sign-in state unavailable.")); }
  });
  return () => data.subscription.unsubscribe();
}

export async function signInWithEmailAndPassword(_auth: Auth, email: string, password: string): Promise<{ user: User }> {
  let result;
  try { result = await supabase.auth.signInWithPassword({ email, password }); }
  catch { throw authError("auth/network-request-failed", "Network error. Check your connection and try again."); }
  const { data, error } = result;
  if (error || !data.user) {
    const status = (error as { status?: number } | null)?.status;
    const code = (error as { code?: string } | null)?.code || "";
    if (status === 429 || /rate|too_many/u.test(code)) throw authError("auth/too-many-requests", "Too many attempts. Try again later.");
    if (/banned|disabled/u.test(code)) throw authError("auth/user-disabled", "This account is disabled.");
    if (!status || status >= 500) throw authError("auth/network-request-failed", "Sign-in is unavailable right now.");
    reportFailedLogin(email);
    throw authError("auth/invalid-credential", "Incorrect email or password.");
  }
  if (mfaPending(data.session)) {
    auth.currentUser = null;
    throw authError("auth/multi-factor-auth-required", "Enter the code from your authenticator app.");
  }
  auth.currentUser = toUser(data.user);
  return { user: auth.currentUser! };
}

// ── Two-factor sign-in ──────────────────────────────────────────────────────
const API_BASE = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5002";

function mfaError(error: unknown): AuthError {
  const status = (error as { status?: number } | null)?.status;
  const code = (error as { code?: string } | null)?.code || "";
  if (status === 429 || /rate|too_many/u.test(code)) return authError("auth/too-many-requests", "Too many attempts. Wait a few minutes and try again.");
  if (/invalid|expired|mfa_verification_failed/u.test(code) || status === 422 || status === 400) {
    return authError("auth/invalid-verification-code", "That code is not correct or has expired. Try the newest code.");
  }
  if (/aal2_required|insufficient_aal/u.test(code)) return authError("auth/requires-recent-login", "Sign in again with your authenticator code first.");
  return authError("auth/network-request-failed", "Two-factor sign-in is unavailable right now. Please try again.");
}
async function settled(): Promise<{ user: User }> {
  const { data } = await supabase.auth.refreshSession();
  if (!data.session || mfaPending(data.session)) throw authError("auth/user-token-expired", "Your session has ended. Please sign in again.");
  auth.currentUser = toUser(data.session.user);
  return { user: auth.currentUser! };
}
const cleanCode = (code: string) => code.replace(/\s+/gu, "");

/** Finishes a sign-in that is waiting for the 6-digit authenticator code. */
export async function verifyMfaCode(code: string): Promise<{ user: User }> {
  const factors = await supabase.auth.mfa.listFactors();
  const factor = factors.data?.totp?.[0];
  if (factors.error || !factor) throw authError("auth/user-token-expired", "Your session has ended. Please sign in again.");
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code: cleanCode(code) });
  if (error) throw mfaError(error);
  return settled();
}

// ── Confirming sensitive actions ─────────────────────────────────────────────
// Creating, replacing or revoking an API key, starting a plan checkout, deleting the
// account and making new recovery codes need an authenticator code entered in the last
// few minutes. When the API answers MFA_REAUTH_REQUIRED, the code dialog
// (MfaReconfirmDialog) asks for it and the request is sent once more.
export const MFA_REAUTH_REQUIRED = "MFA_REAUTH_REQUIRED";
let reconfirmPrompt: (() => Promise<boolean>) | null = null;
/** The dialog registers itself here; returns the function that removes it. */
export function setReconfirmPrompt(prompt: () => Promise<boolean>): () => void {
  reconfirmPrompt = prompt;
  return () => { if (reconfirmPrompt === prompt) reconfirmPrompt = null; };
}
async function asksForCode(response: Response): Promise<boolean> {
  if (response.status !== 403) return false;
  const body = await response.clone().json().catch(() => null) as { code?: unknown } | null;
  return body?.code === MFA_REAUTH_REQUIRED;
}
/**
 * Sends a request that may need the authenticator code again. `send` must read the
 * sign-in token itself (user.getIdToken()), so the retry carries the new one. If the
 * person cancels, the API's own refusal is returned for the caller to show.
 */
export async function withRecentMfa(send: () => Promise<Response>): Promise<Response> {
  const first = await send();
  if (!reconfirmPrompt || !(await asksForCode(first))) return first;
  return (await reconfirmPrompt()) ? send() : first;
}
/** Enters the authenticator code again in a signed-in session (MfaReconfirmDialog). */
export const reconfirmMfaCode = (code: string) => verifyMfaCode(code);

async function apiCall<T>(path: string, method: "GET" | "POST" | "DELETE", body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await withRecentMfa(async () => {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (!token) throw authError("auth/user-token-expired", "Your session has ended. Please sign in again.");
      return fetch(`${API_BASE}/api/v1/auth${path}`, { method,
        headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined });
    });
  } catch (cause) {
    if ((cause as AuthError | null)?.code === "auth/user-token-expired") throw cause;
    throw authError("auth/network-request-failed", "Network error. Check your connection and try again.");
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const code = response.status === 429 ? "auth/too-many-requests"
      : payload?.code === "CODE_INVALID" ? "auth/invalid-verification-code"
      : payload?.code === MFA_REAUTH_REQUIRED ? "auth/requires-recent-login" : "auth/network-request-failed";
    throw authError(code, payload?.error || "Two-factor sign-in is unavailable right now. Please try again.");
  }
  return payload as T;
}

/** Admin without an authenticator app: emails a 6-digit code for this sign-in. */
export async function sendEmailSignInCode(): Promise<{ sentTo?: string; confirmed?: boolean }> {
  return apiCall<{ sentTo?: string; confirmed?: boolean }>("/mfa/email/send", "POST");
}
/** Confirms this sign-in with the emailed code. */
export async function verifyEmailSignInCode(code: string): Promise<void> {
  await apiCall("/mfa/email/verify", "POST", { code: code.replace(/\s+/g, "") });
}

/** Finishes a waiting sign-in with a one-time recovery code. This turns two-factor sign-in off. */
export async function recoverWithCode(code: string): Promise<{ user: User }> {
  await apiCall("/mfa/recover", "POST", { code });
  return settled();
}

/** Leaves a sign-in that is waiting for the authenticator code. */
export async function cancelMfaSignIn(): Promise<void> {
  await supabase.auth.signOut({ scope: "local" }).catch(() => {});
  auth.currentUser = null;
}

export interface MfaStatus { enrolled: boolean; required: boolean; recoveryCodesLeft: number }
export async function readMfaStatus(): Promise<MfaStatus> {
  const result = await apiCall<{ mfaEnrolled: boolean; mfaRequired: boolean; remaining: number }>("/mfa/recovery-codes", "GET");
  return { enrolled: !!result.mfaEnrolled, required: !!result.mfaRequired, recoveryCodesLeft: Number(result.remaining) || 0 };
}

export interface TotpEnrollment { factorId: string; qrCode: string; secret: string }
/** Starts authenticator setup: a QR code and the same key as text. Unfinished earlier setups are removed. */
export async function startTotpEnrollment(): Promise<TotpEnrollment> {
  const factors = await supabase.auth.mfa.listFactors();
  for (const factor of factors.data?.all || []) {
    if (factor.status !== "verified") await supabase.auth.mfa.unenroll({ factorId: factor.id });
  }
  const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: `Authenticator ${new Date().toISOString().slice(0, 10)}` });
  if (error || !data) throw mfaError(error);
  return { factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret };
}

/** Confirms setup with the first code, then creates recovery codes (shown once). */
export async function finishTotpEnrollment(factorId: string, code: string): Promise<{ recoveryCodes: string[] }> {
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code: cleanCode(code) });
  if (error) throw mfaError(error);
  await settled();
  return { recoveryCodes: await createRecoveryCodes() };
}

/** A new set of recovery codes; the earlier ones stop working. */
export async function createRecoveryCodes(): Promise<string[]> {
  return (await apiCall<{ codes: string[] }>("/mfa/recovery-codes", "POST")).codes;
}

/** Turns two-factor sign-in off (needs a session that entered the code) and removes the recovery codes. */
export async function disableMfa(): Promise<void> {
  const factors = await supabase.auth.mfa.listFactors();
  for (const factor of factors.data?.all || []) {
    const { error } = await supabase.auth.mfa.unenroll({ factorId: factor.id });
    if (error) throw mfaError(error);
  }
  await settled();
  await apiCall("/mfa/recovery-codes", "DELETE").catch(() => {});
}

// Wrong passwords are reported to the API so the account owner is emailed after several
// attempts (security alerts). Fire and forget: the reply never says if the account exists.
function reportFailedLogin(email: string) {
  const base = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5002";
  void fetch(`${base}/api/v1/auth/security/failed-login`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }), keepalive: true }).catch(() => {});
}

export async function signOut(_auth: Auth): Promise<void> {
  // This browser only; other devices stay signed in.
  const { error } = await supabase.auth.signOut({ scope: "local" });
  if (error) throw authError("auth/network-request-failed", "Could not sign out. Please try again.");
  auth.currentUser = null;
}

// ── Security log ────────────────────────────────────────────────────────────
export interface SecurityEvent { id: string; type: string; severity: string; title: string; ip: string | null; device: string | null; createdAt: string | null }
export async function readSecurityEvents(): Promise<SecurityEvent[]> {
  return (await apiCall<{ events: SecurityEvent[] }>("/security/events", "GET")).events || [];
}
/** Ends every sign-in session of the account, this one included. */
export async function signOutEverywhere(): Promise<void> {
  await apiCall("/security/sign-out-everywhere", "POST");
  await supabase.auth.signOut({ scope: "local" }).catch(() => {});
  auth.currentUser = null;
}
