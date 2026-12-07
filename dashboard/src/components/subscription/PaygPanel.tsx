"use client";

// Pay as you go on Plan & Billing: balance, this month's products and cost, an
// estimate for the whole month, top-ups through PayMongo and a monthly spending cap.
// The API owns every number (GET /api/v1/payg); this only shows and sends.
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Wallet } from "lucide-react";
import { useAuth } from "@/lib/supabase/auth-context";
import { withRecentMfa } from "@/lib/supabase-auth";
import { usePlanCatalog } from "@/lib/plan-request-policy";

const API_BASE = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5002";

export interface PaygSummary {
  active: boolean;
  balanceCentavos: number;
  lastTopUpCentavos: number;
  month: { window: string; resetsAt: string; products: number; spentCentavos: number; estimatedCentavos: number };
  monthlyCapCentavos: number | null;
  productsAvailable: number;
  limitedBy: "balance" | "cap" | null;
  lowBalance: boolean;
  pricing: { centavosPerProduct: number; pricePerThousandCentavos: number; topUpCentavos: number[]; maxCapCentavos: number };
}

export const peso = (centavos: number) =>
  `₱${(centavos / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const whole = (centavos: number) => `₱${(centavos / 100).toLocaleString("en-US")}`;

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return <div className="rounded-xl border border-slate-700/70 bg-white/[0.03] p-4">
    <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">{label}</p>
    <p className="mt-1 text-2xl font-bold text-white tabular-nums">{value}</p>
    {note && <p className="mt-1 text-xs text-slate-400">{note}</p>}
  </div>;
}

export default function PaygPanel({ canTopUp }: { canTopUp: boolean }) {
  const { user } = useAuth();
  const { requestPolicyVersion } = usePlanCatalog(true);
  const [summary, setSummary] = useState<PaygSummary | null>(null);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "error" | "ok"; text: string } | null>(null);
  const [capInput, setCapInput] = useState("");
  // The latest user, so a new object for the same account doesn't reload the panel
  // (a reload would also clear what the customer is typing in the cap box).
  const userRef = useRef(user);
  useEffect(() => { userRef.current = user; }, [user]);
  const uid = user?.uid ?? null;

  const authed = useCallback(async (path: string, init: RequestInit = {}) => {
    const token = await userRef.current!.getIdToken();
    return fetch(`${API_BASE}${path}`, { ...init, cache: "no-store",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...(init.headers || {}) } });
  }, []);

  useEffect(() => {
    if (!uid) return;
    let active = true;
    void (async () => {
      try {
        const response = await authed("/api/v1/payg");
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Balance unavailable.");
        if (!active) return;
        setSummary(body);
        setCapInput(body.monthlyCapCentavos === null ? "" : String(body.monthlyCapCentavos / 100));
        setLoadError("");
      } catch (error) { if (active) setLoadError(error instanceof Error ? error.message : "Balance unavailable."); }
    })();
    return () => { active = false; };
  }, [uid, authed]);

  const topUp = async (centavos: number) => {
    if (!user) return;
    setBusy(`topup-${centavos}`); setMessage(null);
    try {
      // Two-factor accounts may be asked for their authenticator code again first.
      const response = await withRecentMfa(async () => {
        const token = await user.getIdToken();
        return fetch(`${API_BASE}/api/v1/checkout/create-gcash`, { method: "POST", cache: "no-store",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ plan: `payg_${centavos / 100}`, requestPolicyVersion }) });
      });
      const data = await response.json();
      if (!response.ok || !data.checkoutUrl) throw new Error(data.code === "PAYMENT_CONFIG"
        ? "Payment service is not configured yet. Please notify the system administrator."
        : data.error || data.message || "Could not start the top-up. Please try again.");
      window.location.assign(data.checkoutUrl);
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "Could not start the top-up." });
      setBusy(null);
    }
  };

  const saveCap = async (remove = false) => {
    const pesos = Number(capInput);
    if (!remove && !(capInput.trim() && Number.isFinite(pesos) && pesos > 0)) {
      setMessage({ tone: "error", text: "Enter the most you want to spend in a month, in pesos." });
      return;
    }
    setBusy("cap"); setMessage(null);
    try {
      const response = await authed("/api/v1/payg/cap", { method: "PUT",
        body: JSON.stringify({ monthlyCapCentavos: remove ? null : Math.round(pesos * 100) }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Could not save the cap.");
      setSummary(body);
      setCapInput(body.monthlyCapCentavos === null ? "" : String(body.monthlyCapCentavos / 100));
      setMessage({ tone: "ok", text: remove ? "Spending cap removed." : `Spending cap set to ${whole(body.monthlyCapCentavos)} a month.` });
    } catch (error) { setMessage({ tone: "error", text: error instanceof Error ? error.message : "Could not save the cap." }); }
    finally { setBusy(null); }
  };

  const empty = summary ? summary.balanceCentavos < summary.pricing.centavosPerProduct : false;
  return <section aria-labelledby="payg-title" className="rounded-2xl border border-cyan-500/30 bg-[#0d1526] p-5 shadow-lg shadow-slate-950/20 sm:p-7">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <p className="text-sm font-semibold uppercase tracking-[0.14em] text-cyan-300">Pay as you go</p>
        <h2 id="payg-title" className="mt-1 flex items-center gap-2 text-2xl font-bold text-white"><Wallet className="h-6 w-6 text-cyan-300" aria-hidden="true" />Prepaid balance</h2>
        <p className="mt-2 max-w-2xl text-sm text-slate-400">₱50 per 1,000 products, no monthly fee and no expiry. Each product variant sent counts as one; one app receiving the same variant again this month is free. One API key for all three segments.</p>
      </div>
      {summary?.active && <span className="rounded-full border border-emerald-400/30 bg-emerald-400/10 px-3 py-1 text-xs font-semibold text-emerald-200">YOUR PLAN</span>}
    </div>

    {loadError && <p role="alert" className="mt-5 text-sm text-rose-300">{loadError}</p>}
    {!summary && !loadError && <p role="status" className="mt-5 text-sm text-slate-400">Loading your balance…</p>}

    {summary && <>
      {(empty || summary.lowBalance || summary.limitedBy === "cap") && summary.active && <div role="status" className="mt-5 flex items-start gap-3 rounded-xl border border-amber-400/30 bg-amber-400/10 p-4">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-300" aria-hidden="true" />
        <p className="text-sm text-amber-100">{empty
          ? "Your balance has run out. Product API requests are refused (HTTP 402) until you top up."
          : summary.limitedBy === "cap"
            ? `This month's spending cap is reached. Requests are refused (HTTP 429) until it resets on ${new Date(summary.month.resetsAt).toLocaleDateString(undefined, { dateStyle: "medium" })}, or raise the cap below.`
            : "Your balance is at 20% or less of your last top-up. Top up to avoid interruptions."}</p>
      </div>}

      <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Tile label="Balance" value={peso(summary.balanceCentavos)} note={`Enough for ${summary.productsAvailable.toLocaleString("en-US")} more products${summary.limitedBy === "cap" ? " (cap reached)" : ""}`} />
        <Tile label="Used this month" value={`${summary.month.products.toLocaleString("en-US")} products`} note={`${peso(summary.month.spentCentavos)} so far`} />
        <Tile label="Estimated this month" value={peso(summary.month.estimatedCentavos)} note="At this month's pace so far" />
        <Tile label="Spending cap" value={summary.monthlyCapCentavos === null ? "None" : `${whole(summary.monthlyCapCentavos)} / month`}
          note={summary.monthlyCapCentavos === null ? "Optional" : `${peso(Math.max(0, summary.monthlyCapCentavos - summary.month.spentCentavos))} left this month`} />
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <div>
          <h3 className="text-sm font-semibold text-white">Top up</h3>
          {canTopUp ? <>
            <div className="mt-3 flex flex-wrap gap-2">
              {summary.pricing.topUpCentavos.map(amount => <button key={amount} type="button" disabled={!!busy || !requestPolicyVersion} onClick={() => topUp(amount)}
                className="inline-flex min-h-11 min-w-28 items-center justify-center rounded-xl border border-cyan-400/40 bg-cyan-400/10 px-4 py-2 text-sm font-semibold text-cyan-100 transition-colors hover:bg-cyan-400/20 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300">
                {busy === `topup-${amount}` ? "Opening…" : `Add ${whole(amount)}`}
              </button>)}
            </div>
            <p className="mt-2 text-xs text-slate-400">Paid with QR Ph through PayMongo. {summary.active ? "The credit is added once the payment is confirmed." : "Your account switches to Pay as you go once the payment is confirmed."}</p>
          </> : <p className="mt-3 rounded-xl border border-white/10 px-4 py-3 text-sm text-slate-400">Your monthly plan is still running. You can top up and switch to Pay as you go when it ends; any balance you have stays on your account.</p>}
        </div>
        <form onSubmit={event => { event.preventDefault(); void saveCap(); }}>
          <h3 className="text-sm font-semibold text-white">Monthly spending cap</h3>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <label htmlFor="payg-cap" className="sr-only">Monthly spending cap in pesos</label>
            <div className="flex items-center rounded-xl border border-slate-700 bg-slate-900/60 focus-within:border-cyan-400/60">
              <span className="pl-3 text-sm text-slate-400">₱</span>
              <input id="payg-cap" inputMode="decimal" value={capInput} onChange={event => setCapInput(event.target.value.replace(/[^\d.]/gu, ""))}
                placeholder="e.g. 500" className="w-28 bg-transparent px-2 py-2.5 text-sm text-white placeholder:text-slate-600 focus:outline-none" />
              <span className="pr-3 text-sm text-slate-500">/ month</span>
            </div>
            <button type="submit" disabled={!!busy} className="min-h-11 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300">Save cap</button>
            {summary.monthlyCapCentavos !== null && <button type="button" disabled={!!busy} onClick={() => saveCap(true)}
              className="min-h-11 rounded-xl border border-white/10 px-4 py-2 text-sm text-slate-300 hover:bg-white/5 disabled:opacity-50">Remove</button>}
          </div>
          <p className="mt-2 text-xs text-slate-400">When this month&apos;s spending reaches the cap, requests stop (HTTP 429) until the 1st, even with balance left.</p>
        </form>
      </div>
      {message && <p role={message.tone === "error" ? "alert" : "status"} className={`mt-4 text-sm ${message.tone === "error" ? "text-rose-300" : "text-emerald-300"}`}>{message.text}</p>}
    </>}
  </section>;
}
