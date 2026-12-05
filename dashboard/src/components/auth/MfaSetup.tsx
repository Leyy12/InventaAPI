"use client";
// Authenticator app setup: scan the QR code (or type the key), confirm with the first
// code, then save the one-time recovery codes. Also used to show a new set of codes.
// Keep this file identical in dashboard/ and admin-panel/.
import { useEffect, useRef, useState } from "react";
import { AlertCircle, Check, Copy, Download, Loader2 } from "lucide-react";
import { startTotpEnrollment, finishTotpEnrollment, type TotpEnrollment } from "@/lib/supabase-auth";

const inputClass = "w-full bg-slate-900/50 border border-slate-700 rounded-xl px-4 py-2.5 text-center text-lg tracking-[0.3em] text-slate-200 focus:outline-none focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50 transition-all placeholder:text-slate-600 placeholder:tracking-normal placeholder:text-sm";
const buttonClass = "w-full bg-indigo-600 hover:bg-indigo-500 text-white font-semibold rounded-xl py-2.5 text-sm transition-colors disabled:opacity-60 disabled:cursor-not-allowed flex items-center justify-center";
const secondaryClass = "flex items-center justify-center gap-2 rounded-xl border border-slate-700 px-3 py-2 text-xs font-medium text-slate-300 transition-colors hover:bg-slate-800";

/** The recovery codes, shown once, with copy and download. */
export function RecoveryCodes({ codes, onDone, doneLabel = "I saved my recovery codes" }: { codes: string[]; onDone: () => void; doneLabel?: string }) {
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);
  const text = `InventaAPI recovery codes (each works once)\n\n${codes.join("\n")}\n`;
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* user can select the text */ }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const link = Object.assign(document.createElement("a"), { href: url, download: "inventaapi-recovery-codes.txt" });
    link.click(); URL.revokeObjectURL(url);
  };
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-200">
        <p className="font-semibold">Save these recovery codes now</p>
        <p className="mt-1">If you lose your phone, each code lets you sign in once. They will not be shown again.</p>
      </div>
      <ul className="grid grid-cols-2 gap-2 rounded-xl border border-slate-700 bg-slate-950/60 p-4 font-mono text-sm text-slate-200" aria-label="Recovery codes">
        {codes.map(code => <li key={code} className="text-center">{code}</li>)}
      </ul>
      <div className="grid grid-cols-2 gap-2">
        <button type="button" onClick={() => void copy()} className={secondaryClass}>
          {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}{copied ? "Copied" : "Copy"}
        </button>
        <button type="button" onClick={download} className={secondaryClass}><Download className="h-4 w-4" />Download</button>
      </div>
      <label className="flex items-center gap-2 text-sm text-slate-300">
        <input type="checkbox" checked={saved} onChange={e => setSaved(e.target.checked)} className="h-4 w-4 rounded border-slate-600" />
        I stored these codes in a safe place
      </label>
      <button type="button" disabled={!saved} onClick={onDone} className={buttonClass}>{doneLabel}</button>
    </div>
  );
}

interface Props { onComplete: () => void; onCancel?: () => void }

export default function MfaSetup({ onComplete, onCancel }: Props) {
  const [enrollment, setEnrollment] = useState<TotpEnrollment | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const started = useRef(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    startTotpEnrollment().then(setEnrollment, cause => setError(cause instanceof Error ? cause.message : "Setup is unavailable right now."));
  }, []);
  useEffect(() => { if (enrollment) input.current?.focus(); }, [enrollment]);

  const confirm = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!enrollment || busy) return;
    setBusy(true); setError("");
    try { setCodes((await finishTotpEnrollment(enrollment.factorId, code)).recoveryCodes); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "That code did not work. Try again."); setCode(""); }
    finally { setBusy(false); }
  };

  if (codes) return <RecoveryCodes codes={codes} onDone={onComplete} />;
  return (
    <form onSubmit={confirm} className="space-y-4">
      <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-300">
        <li>Install an authenticator app (Google Authenticator, Microsoft Authenticator, Authy or 1Password).</li>
        <li>Scan this QR code with the app, or type the setup key.</li>
        <li>Enter the 6-digit code the app shows.</li>
      </ol>
      {error && (
        <div role="alert" className="flex items-start gap-3 rounded-lg border border-red-500/20 bg-red-500/10 p-3 text-sm text-red-400">
          <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" /><p>{error}</p>
        </div>
      )}
      {!enrollment && !error && <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div>}
      {enrollment && (
        <>
          <div className="flex justify-center">
            {/* Supabase returns the QR code as an SVG data URL; it never leaves the browser. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={enrollment.qrCode} alt="QR code for your authenticator app" width={176} height={176} className="rounded-lg bg-white p-2" />
          </div>
          <div className="text-center text-xs text-slate-400">
            Setup key: <code className="select-all break-all font-mono text-slate-200">{enrollment.secret}</code>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="mfa-setup-code" className="ml-1 text-sm font-medium text-slate-300">Code from the app</label>
            <input ref={input} id="mfa-setup-code" value={code} onChange={e => setCode(e.target.value)} disabled={busy} required
              inputMode="numeric" autoComplete="one-time-code" maxLength={7} placeholder="123456" className={inputClass} />
          </div>
          <button type="submit" disabled={busy || !/^\d{6}$/u.test(code.replace(/\s/gu, ""))} className={buttonClass}>
            {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : "Turn on two-factor authentication"}
          </button>
        </>
      )}
      {onCancel && <button type="button" onClick={onCancel} disabled={busy} className="w-full text-xs text-slate-400 hover:text-slate-200">Cancel</button>}
    </form>
  );
}
