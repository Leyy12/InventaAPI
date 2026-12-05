"use client";
// Settings card: turn two-factor authentication on or off, and make new recovery codes.
// Accounts that must use it (admins) cannot turn it off here.
// Keep this file identical in dashboard/ and admin-panel/.
import { useCallback, useEffect, useState } from "react";
import { AlertCircle, Loader2, ShieldCheck, ShieldOff } from "lucide-react";
import { readMfaStatus, createRecoveryCodes, disableMfa, type MfaStatus } from "@/lib/supabase-auth";
import MfaSetup, { RecoveryCodes } from "./MfaSetup";

type View = "status" | "setup" | "codes" | "confirm-disable" | "confirm-codes";
const primary = "rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-indigo-500 disabled:opacity-60";
const secondary = "rounded-xl border border-slate-700 px-4 py-2 text-sm font-medium text-slate-300 transition-colors hover:bg-slate-800 disabled:opacity-60";
const danger = "rounded-xl bg-red-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-red-500 disabled:opacity-60";

export default function TwoFactorSettings() {
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [view, setView] = useState<View>("status");
  const [codes, setCodes] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError("");
    try { setStatus(await readMfaStatus()); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load two-factor settings."); }
  }, []);
  useEffect(() => {
    readMfaStatus().then(setStatus, cause => setError(cause instanceof Error ? cause.message : "Could not load two-factor settings."));
  }, []);

  const run = async (action: () => Promise<void>) => {
    setBusy(true); setError("");
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Something went wrong. Please try again."); }
    finally { setBusy(false); }
  };
  const finish = () => { setView("status"); setCodes([]); void load(); };

  return (
    <section className="glass-card rounded-xl border border-slate-800 p-6" aria-labelledby="two-factor-title">
      <div className="flex items-start gap-3">
        {status?.enrolled ? <ShieldCheck className="mt-0.5 h-6 w-6 text-emerald-400" /> : <ShieldOff className="mt-0.5 h-6 w-6 text-slate-500" />}
        <div className="flex-1">
          <h2 id="two-factor-title" className="text-lg font-semibold text-white">Two-factor authentication</h2>
          <p className="mt-1 text-sm text-slate-400">
            Ask for a 6-digit code from an authenticator app every time you sign in, so a stolen password alone cannot open your account.
          </p>
        </div>
        {status && (
          <span className={`rounded-full px-3 py-1 text-xs font-semibold ${status.enrolled ? "bg-emerald-500/15 text-emerald-300" : "bg-slate-700/50 text-slate-300"}`}>
            {status.enrolled ? "On" : "Off"}
          </span>
        )}
      </div>

      {error && (
        <div role="alert" className="mt-4 flex items-start gap-3 rounded-lg border border-red-500/20 bg-red-500/10 p-3 text-sm text-red-400">
          <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" /><p>{error}</p>
        </div>
      )}

      <div className="mt-5 max-w-md">
        {!status && !error && <Loader2 className="h-5 w-5 animate-spin text-slate-400" />}

        {status && view === "status" && !status.enrolled && (
          <div className="space-y-3">
            {status.required && <p className="text-sm text-amber-300">Your account type must use two-factor authentication.</p>}
            <button type="button" className={primary} onClick={() => setView("setup")}>Set up authenticator app</button>
          </div>
        )}

        {status && view === "status" && status.enrolled && (
          <div className="space-y-4">
            <p className="text-sm text-slate-300">
              Recovery codes left: <span className={`font-semibold ${status.recoveryCodesLeft <= 2 ? "text-amber-300" : "text-white"}`}>{status.recoveryCodesLeft}</span>
              {status.recoveryCodesLeft <= 2 && " · make a new set so you are not locked out"}
            </p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={secondary} onClick={() => setView("confirm-codes")}>New recovery codes</button>
              {!status.required && <button type="button" className={secondary} onClick={() => setView("confirm-disable")}>Turn off</button>}
            </div>
          </div>
        )}

        {view === "setup" && <MfaSetup onComplete={finish} onCancel={() => setView("status")} />}

        {view === "confirm-codes" && (
          <div className="space-y-3">
            <p className="text-sm text-slate-300">Your current recovery codes will stop working. Continue?</p>
            <div className="flex gap-2">
              <button type="button" disabled={busy} className={primary}
                onClick={() => void run(async () => { setCodes(await createRecoveryCodes()); setView("codes"); })}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Create new codes"}
              </button>
              <button type="button" disabled={busy} className={secondary} onClick={() => setView("status")}>Cancel</button>
            </div>
          </div>
        )}

        {view === "codes" && <RecoveryCodes codes={codes} onDone={finish} doneLabel="Done" />}

        {view === "confirm-disable" && (
          <div className="space-y-3">
            <p className="text-sm text-slate-300">Turn off two-factor authentication? Your password alone will open your account, and your recovery codes will be deleted.</p>
            <div className="flex gap-2">
              <button type="button" disabled={busy} className={danger}
                onClick={() => void run(async () => { await disableMfa(); finish(); })}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Turn off"}
              </button>
              <button type="button" disabled={busy} className={secondary} onClick={() => setView("status")}>Cancel</button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
