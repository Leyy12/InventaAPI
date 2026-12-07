"use client";
// Admin sign-in second step without an authenticator app: a 6-digit code is sent to
// the account's email address and confirms this sign-in only (services/mfa-email.js).
import { useEffect, useRef, useState } from "react";
import { AlertCircle, Loader2, MailCheck } from "lucide-react";
import { sendEmailSignInCode, verifyEmailSignInCode } from "@/lib/supabase-auth";

const inputClass = "w-full bg-slate-900/50 border border-slate-700 rounded-xl px-4 py-2.5 text-center text-lg tracking-[0.3em] text-slate-200 focus:outline-none focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50 transition-all placeholder:text-slate-600 placeholder:tracking-normal placeholder:text-sm";
const buttonClass = "w-full bg-indigo-600 hover:bg-indigo-500 text-white font-semibold rounded-xl py-2.5 text-sm transition-colors disabled:opacity-60 disabled:cursor-not-allowed flex items-center justify-center";
const linkClass = "text-xs text-slate-400 hover:text-slate-200 disabled:opacity-50";

interface Props { onVerified: () => void; onUseApp: () => void; onCancel: () => void }

export default function EmailCodeStep({ onVerified, onUseApp, onCancel }: Props) {
  const [sentTo, setSentTo] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const started = useRef(false);
  const input = useRef<HTMLInputElement>(null);

  const send = async () => {
    setSending(true); setError("");
    try {
      const result = await sendEmailSignInCode();
      if (result.confirmed) { onVerified(); return; }
      setSentTo(result.sentTo || "your email");
      input.current?.focus();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The code could not be sent. Try again."); }
    finally { setSending(false); }
  };
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void send();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const confirm = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError("");
    try { await verifyEmailSignInCode(code); onVerified(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "That code did not work. Try again."); setCode(""); }
    finally { setBusy(false); }
  };

  return (
    <form onSubmit={confirm} className="space-y-4">
      <div className="p-4 rounded-lg bg-indigo-500/10 border border-indigo-500/20 text-sm text-indigo-200 flex gap-3">
        <MailCheck className="w-5 h-5 flex-shrink-0 mt-0.5" />
        <div>
          <p className="font-semibold text-white">Check your email</p>
          <p className="mt-1">{sending && !sentTo ? "Sending a sign-in code…" : sentTo
            ? `We sent a 6-digit code to ${sentTo}. It expires in 10 minutes.` : "Send a code to your email to finish signing in."}</p>
        </div>
      </div>
      {error && (
        <div role="alert" className="p-3 rounded-lg bg-indigo-500/10 border border-indigo-500/20 flex items-start gap-2 text-indigo-300 text-sm">
          <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" /><p>{error}</p>
        </div>
      )}
      <div className="space-y-1.5">
        <label htmlFor="email-code" className="text-sm font-medium text-slate-300 ml-1">Code from the email</label>
        <input id="email-code" ref={input} value={code} onChange={e => setCode(e.target.value.replace(/[^\d]/g, "").slice(0, 6))}
          inputMode="numeric" autoComplete="one-time-code" placeholder="123456" className={inputClass} disabled={busy} />
      </div>
      <button type="submit" disabled={busy || code.length !== 6} className={buttonClass}>
        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : "Verify and sign in"}
      </button>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" onClick={() => void send()} disabled={sending} className={linkClass}>Send a new code</button>
        <button type="button" onClick={onUseApp} className={linkClass}>Use an authenticator app instead</button>
      </div>
      <button type="button" onClick={onCancel} className={`${linkClass} w-full text-center`}>Cancel</button>
    </form>
  );
}
