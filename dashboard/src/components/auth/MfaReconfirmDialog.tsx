"use client";
// "Confirm it's you": asks for the authenticator code again before a sensitive action
// (API keys, plan checkout, account deletion, new recovery codes) when the API answers
// MFA_REAUTH_REQUIRED. Mount once in the root layout; withRecentMfa() opens it.
// Keep this file identical in dashboard/ and admin-panel/.
import { useEffect, useRef, useState } from "react";
import { AlertCircle, Loader2, ShieldCheck } from "lucide-react";
import { reconfirmMfaCode, setReconfirmPrompt } from "@/lib/supabase-auth";

const inputClass = "w-full bg-slate-900/50 border border-slate-700 rounded-xl px-4 py-2.5 text-center text-lg tracking-[0.3em] text-slate-200 focus:outline-none focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50 transition-all placeholder:text-slate-600 placeholder:tracking-normal placeholder:text-sm";

export default function MfaReconfirmDialog() {
  const [resolver, setResolver] = useState<((ok: boolean) => void) | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const waiting = useRef<Promise<boolean> | null>(null);

  useEffect(() => setReconfirmPrompt(() => {
    // Two requests asking at once share one dialog.
    waiting.current ||= new Promise<boolean>(resolve => {
      setCode(""); setError("");
      setResolver(() => (ok: boolean) => { waiting.current = null; setResolver(null); resolve(ok); });
    });
    return waiting.current;
  }), []);

  useEffect(() => {
    if (!resolver) return;
    input.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !busy) { event.preventDefault(); resolver(false); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [resolver, busy]);

  if (!resolver) return null;
  const ready = /^\d{6}$/u.test(code.replace(/\s/gu, ""));
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !ready) return;
    setBusy(true); setError("");
    try {
      await reconfirmMfaCode(code);
      resolver(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "That code did not work. Try the newest code.");
      setCode("");
      input.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  return <div className="fixed inset-0 z-[210] flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm">
    <form onSubmit={submit} role="dialog" aria-modal="true" aria-labelledby="mfa-reconfirm-title" aria-describedby="mfa-reconfirm-text"
      className="w-full max-w-sm space-y-4 rounded-2xl border border-slate-700/70 bg-slate-900 p-6 shadow-2xl animate-fadeIn">
      <div className="flex items-start gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-indigo-500/15 text-indigo-400">
          <ShieldCheck className="h-5 w-5" aria-hidden="true" />
        </div>
        <div>
          <h2 id="mfa-reconfirm-title" className="font-semibold text-white">Confirm it&apos;s you</h2>
          <p id="mfa-reconfirm-text" className="mt-1 text-sm text-slate-400">
            This action needs the 6-digit code from your authenticator app.
          </p>
        </div>
      </div>
      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-500/20 bg-red-500/10 p-3 text-sm text-red-400">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /><p>{error}</p>
        </div>
      )}
      <div className="space-y-1.5">
        <label htmlFor="mfa-reconfirm-code" className="ml-1 text-sm font-medium text-slate-300">Authentication code</label>
        <input ref={input} id="mfa-reconfirm-code" value={code} onChange={e => setCode(e.target.value)} disabled={busy}
          inputMode="numeric" autoComplete="one-time-code" maxLength={7} placeholder="123456" className={inputClass} />
      </div>
      <div className="flex justify-end gap-2">
        <button type="button" disabled={busy} onClick={() => resolver(false)}
          className="rounded-xl px-4 py-2 text-sm font-medium text-slate-300 transition-colors hover:bg-slate-800 disabled:opacity-60">Cancel</button>
        <button type="submit" disabled={busy || !ready}
          className="flex min-w-[96px] items-center justify-center rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-60">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Confirm"}
        </button>
      </div>
    </form>
  </div>;
}
