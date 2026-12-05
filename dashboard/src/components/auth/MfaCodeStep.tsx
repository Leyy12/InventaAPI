"use client";
// Second sign-in step: the 6-digit code from the authenticator app, or a one-time
// recovery code (which turns two-factor sign-in off so the app can be set up again).
// Keep this file identical in dashboard/ and admin-panel/.
import { useEffect, useRef, useState } from "react";
import { AlertCircle, Loader2, ShieldCheck } from "lucide-react";
import { verifyMfaCode, recoverWithCode, cancelMfaSignIn, type User } from "@/lib/supabase-auth";

interface Props {
  /** Called once the sign-in is complete; recovered = a recovery code was used. */
  onVerified: (user: User, recovered: boolean) => void | Promise<void>;
  onCancel: () => void;
}

const inputClass = "w-full bg-slate-900/50 border border-slate-700 rounded-xl px-4 py-2.5 text-center text-lg tracking-[0.3em] text-slate-200 focus:outline-none focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50 transition-all placeholder:text-slate-600 placeholder:tracking-normal placeholder:text-sm";
const buttonClass = "w-full bg-indigo-600 hover:bg-indigo-500 text-white font-semibold rounded-xl py-2.5 text-sm transition-colors disabled:opacity-60 disabled:cursor-not-allowed flex items-center justify-center";

export default function MfaCodeStep({ onVerified, onCancel }: Props) {
  const [recoveryMode, setRecoveryMode] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, [recoveryMode]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError("");
    try {
      const { user } = recoveryMode ? await recoverWithCode(code) : await verifyMfaCode(code);
      await onVerified(user, recoveryMode);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Verification failed. Please try again.");
      setCode("");
      input.current?.focus();
    } finally {
      setBusy(false);
    }
  };
  const cancel = async () => { await cancelMfaSignIn(); onCancel(); };
  const ready = recoveryMode ? code.replace(/[\s-]/gu, "").length === 10 : /^\d{6}$/u.test(code.replace(/\s/gu, ""));

  return (
    <form onSubmit={submit} className="space-y-4" aria-labelledby="mfa-step-title">
      <div className="flex items-start gap-3 rounded-lg border border-indigo-500/20 bg-indigo-500/10 p-4 text-sm text-indigo-200">
        <ShieldCheck className="mt-0.5 h-5 w-5 flex-shrink-0 text-indigo-400" />
        <div>
          <p id="mfa-step-title" className="font-semibold text-white">Two-factor authentication</p>
          <p className="mt-1 text-slate-300">
            {recoveryMode
              ? "Enter one of the recovery codes you saved. Two-factor sign-in will be turned off so you can set up your authenticator app again."
              : "Open your authenticator app and enter the 6-digit code for InventaAPI."}
          </p>
        </div>
      </div>
      {error && (
        <div role="alert" className="flex items-start gap-3 rounded-lg border border-red-500/20 bg-red-500/10 p-3 text-sm text-red-400">
          <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" /><p>{error}</p>
        </div>
      )}
      <div className="space-y-1.5">
        <label htmlFor="mfa-code" className="ml-1 text-sm font-medium text-slate-300">{recoveryMode ? "Recovery code" : "Authentication code"}</label>
        <input ref={input} id="mfa-code" value={code} onChange={e => setCode(e.target.value)} disabled={busy} required
          inputMode={recoveryMode ? "text" : "numeric"} autoComplete="one-time-code" maxLength={recoveryMode ? 13 : 7}
          placeholder={recoveryMode ? "XXXXX-XXXXX" : "123456"} className={inputClass} />
      </div>
      <button type="submit" disabled={busy || !ready} className={buttonClass}>
        {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : recoveryMode ? "Use recovery code" : "Verify"}
      </button>
      <div className="flex items-center justify-between text-xs">
        <button type="button" disabled={busy} onClick={() => { setRecoveryMode(!recoveryMode); setCode(""); setError(""); }}
          className="text-indigo-400 transition-colors hover:text-indigo-300">
          {recoveryMode ? "Use authenticator app instead" : "Lost your phone? Use a recovery code"}
        </button>
        <button type="button" disabled={busy} onClick={() => void cancel()} className="text-slate-400 transition-colors hover:text-slate-200">
          Cancel
        </button>
      </div>
    </form>
  );
}
