"use client";
// Security log card: recent security events of this account (new sign-ins, password
// and two-factor changes, API key changes) and "Sign out everywhere".
// Keep this file identical in dashboard/ and admin-panel/.
import { useEffect, useState } from "react";
import { AlertCircle, AlertTriangle, Info, Loader2, LogOut, ShieldAlert } from "lucide-react";
import { readSecurityEvents, signOutEverywhere, type SecurityEvent } from "@/lib/supabase-auth";

const when = (iso: string | null) => iso
  ? new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }) : "Unknown time";
const icon = (severity: string) => severity === "critical" ? <ShieldAlert className="h-4 w-4 text-red-400" />
  : severity === "warning" ? <AlertTriangle className="h-4 w-4 text-amber-400" /> : <Info className="h-4 w-4 text-sky-400" />;

export default function SecurityLog({ onSignedOut }: { onSignedOut: () => void }) {
  const [events, setEvents] = useState<SecurityEvent[] | null>(null);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    readSecurityEvents().then(setEvents, cause => setError(cause instanceof Error ? cause.message : "The security log is unavailable right now."));
  }, []);

  const signOutAll = async () => {
    setBusy(true); setError("");
    try { await signOutEverywhere(); onSignedOut(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not sign out other devices."); setBusy(false); }
  };

  return (
    <section className="glass-card rounded-xl border border-slate-800 p-6" aria-labelledby="security-log-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="security-log-title" className="text-lg font-semibold text-white">Security activity</h2>
          <p className="mt-1 text-sm text-slate-400">We email you when one of these happens. Do not recognise something? Sign out everywhere and change your password.</p>
        </div>
        {!confirming && (
          <button type="button" onClick={() => setConfirming(true)}
            className="flex items-center gap-2 rounded-xl border border-slate-700 px-4 py-2 text-sm font-medium text-slate-300 transition-colors hover:bg-slate-800">
            <LogOut className="h-4 w-4" />Sign out everywhere
          </button>
        )}
      </div>

      {confirming && (
        <div className="mt-4 space-y-3 rounded-lg border border-slate-700 bg-slate-900/60 p-4">
          <p className="text-sm text-slate-300">Sign out of every device and browser, including this one? You will need to sign in again.</p>
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={() => void signOutAll()}
              className="rounded-xl bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-500 disabled:opacity-60">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Sign out everywhere"}
            </button>
            <button type="button" disabled={busy} onClick={() => setConfirming(false)}
              className="rounded-xl border border-slate-700 px-4 py-2 text-sm text-slate-300 hover:bg-slate-800">Cancel</button>
          </div>
        </div>
      )}

      {error && (
        <div role="alert" className="mt-4 flex items-start gap-3 rounded-lg border border-red-500/20 bg-red-500/10 p-3 text-sm text-red-400">
          <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" /><p>{error}</p>
        </div>
      )}

      <div className="mt-5">
        {!events && !error && <Loader2 className="h-5 w-5 animate-spin text-slate-400" />}
        {events && events.length === 0 && <p className="text-sm text-slate-500">No security activity yet.</p>}
        {events && events.length > 0 && (
          <ul className="divide-y divide-slate-800">
            {events.map(event => (
              <li key={event.id} className="flex items-start gap-3 py-3">
                <span className="mt-0.5">{icon(event.severity)}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-slate-200">{event.title}</p>
                  <p className="text-xs text-slate-500">
                    {when(event.createdAt)}{event.device ? ` · ${event.device}` : ""}{event.ip ? ` · IP ${event.ip}` : ""}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
