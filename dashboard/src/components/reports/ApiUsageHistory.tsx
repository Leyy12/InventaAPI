"use client";
// API usage history (GET /api/v1/account/usage): request counts per day, per key,
// per endpoint and per status for the last 7 / 30 / 90 days.
import { useEffect, useState } from "react";
import type { User } from "@/lib/supabase-auth";

interface DayRow { day: string; total: number; success: number; clientErrors: number; serverErrors: number }
interface KeyRow { keyId: string; keyName: string | null; today: number; month: number; period: number }
export interface AccountUsage {
  days: number; since: string; today: number; month: number; period: number; errorRate: number;
  daily: DayRow[]; hoursToday: number[]; keys: KeyRow[]; endpoints: Record<string, number>; codes: Record<string, number>;
}

const API_BASE = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5002";
const RANGES = [7, 30, 90] as const;
const fmt = (n: number) => n.toLocaleString("en-US");
const dayLabel = (day: string, opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" }) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", { ...opts, timeZone: "UTC" });
const STATUS_TEXT: Record<string, string> = { 200: "OK", 400: "Bad request", 401: "Unauthorized", 403: "Forbidden", 404: "Not found",
  429: "Allowance / rate limit", 500: "Server error", 503: "Unavailable" };

async function readUsage(user: User, days: number, signal: AbortSignal): Promise<AccountUsage> {
  const token = await user.getIdToken();
  const response = await fetch(`${API_BASE}/api/v1/account/usage?days=${days}`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store", signal });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Usage is unavailable right now.");
  return data as AccountUsage;
}

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return <div className="rounded-xl border border-slate-700/50 bg-[#0d1526] p-5">
    <p className="text-sm text-slate-400">{label}</p>
    <p className="mt-2 text-2xl font-semibold text-white">{value}</p>
    {note && <p className="mt-1 text-xs text-slate-500">{note}</p>}
  </div>;
}

// One series (requests per day): bars from the baseline, 2px gaps, hover tooltip.
function DailyChart({ rows }: { rows: DayRow[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...rows.map(r => r.total));
  const ticks = [max, Math.round(max / 2), 0];
  const every = Math.ceil(rows.length / 7);
  const active = hover === null ? null : rows[hover];
  return <div className="relative">
    <div className="flex gap-3">
      <div className="flex h-48 flex-col justify-between text-right text-[11px] leading-none text-slate-500" aria-hidden="true">
        {ticks.map((t, i) => <span key={t} className={i === 0 ? "" : i === ticks.length - 1 ? "" : "-translate-y-1/2"}>{fmt(t)}</span>)}
      </div>
      <div className="relative flex-1">
        <div className="pointer-events-none absolute inset-x-0 top-0 flex h-48 flex-col justify-between" aria-hidden="true">
          {ticks.map(t => <div key={t} className="h-0 border-t border-slate-800" />)}
        </div>
        <div className="relative flex h-48 items-end gap-[2px]" role="img"
          aria-label={`Requests per day, ${rows[0] ? dayLabel(rows[0].day) : ""} to ${rows.at(-1) ? dayLabel(rows.at(-1)!.day) : ""}`}
          onMouseLeave={() => setHover(null)}>
          {rows.map((row, i) => (
            <div key={row.day} className="flex h-full flex-1 items-end" onMouseEnter={() => setHover(i)}
              onFocus={() => setHover(i)} tabIndex={0} aria-label={`${dayLabel(row.day)}: ${fmt(row.total)} requests`}>
              <div className={`w-full rounded-t-[4px] transition-colors ${hover === i ? "bg-indigo-300" : "bg-indigo-500"}`}
                style={{ height: row.total ? `${Math.max(2, (row.total / max) * 100)}%` : "0" }} />
            </div>
          ))}
        </div>
        <div className="mt-1 flex gap-[2px] text-[11px] text-slate-500" aria-hidden="true">
          {rows.map((row, i) => <span key={row.day} className="flex-1 overflow-visible whitespace-nowrap text-center">{i % every === 0 ? dayLabel(row.day) : ""}</span>)}
        </div>
        {active && hover !== null && (
          <div className="pointer-events-none absolute -top-2 z-10 w-44 -translate-x-1/2 -translate-y-full rounded-lg border border-slate-700 bg-slate-900 p-3 text-xs shadow-xl"
            style={{ left: `${((hover + 0.5) / rows.length) * 100}%` }}>
            <p className="font-semibold text-white">{dayLabel(active.day, { weekday: "short", month: "short", day: "numeric" })}</p>
            <p className="mt-1 text-slate-300">{fmt(active.total)} request{active.total === 1 ? "" : "s"}</p>
            <p className="text-slate-400">{fmt(active.success)} successful</p>
            <p className="text-slate-400">{fmt(active.clientErrors)} refused / client errors</p>
            <p className="text-slate-400">{fmt(active.serverErrors)} server error{active.serverErrors === 1 ? "" : "s"}</p>
          </div>
        )}
      </div>
    </div>
  </div>;
}

function Breakdown({ title, rows }: { title: string; rows: [string, number][] }) {
  const total = rows.reduce((sum, [, n]) => sum + n, 0) || 1;
  return <div className="rounded-xl border border-slate-700/50 bg-[#0d1526] p-5">
    <h3 className="text-sm font-semibold text-white">{title}</h3>
    {rows.length === 0 ? <p className="mt-3 text-sm text-slate-500">No requests yet.</p> :
      <ul className="mt-3 space-y-2">
        {rows.map(([label, n]) => <li key={label}>
          <div className="flex justify-between text-sm"><span className="text-slate-300">{label}</span><span className="text-slate-400">{fmt(n)}</span></div>
          <div className="mt-1 h-1.5 rounded-full bg-slate-800"><div className="h-1.5 rounded-full bg-indigo-500" style={{ width: `${(n / total) * 100}%` }} /></div>
        </li>)}
      </ul>}
  </div>;
}

export default function ApiUsageHistory({ user }: { user: User }) {
  const [days, setDays] = useState<number>(30);
  const [state, setState] = useState<{ status: "loading" | "ready" | "error"; usage: AccountUsage | null; error?: string }>({ status: "loading", usage: null });
  const [asTable, setAsTable] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    readUsage(user, days, controller.signal).then(usage => setState({ status: "ready", usage }),
      error => { if (!controller.signal.aborted) setState({ status: "error", usage: null, error: error instanceof Error ? error.message : "Usage is unavailable." }); });
    return () => controller.abort();
  }, [user, days, retry]);
  const usage = state.usage;

  return <section aria-labelledby="api-usage-title" className="space-y-4">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h2 id="api-usage-title" className="text-xl font-semibold text-white">API usage</h2>
        <p className="text-sm text-slate-400">Requests made with your API keys (UTC days). Refused requests (401, 403, 429) are counted too.</p>
      </div>
      <div className="flex gap-1 rounded-lg border border-slate-700 p-1" role="group" aria-label="Time range">
        {RANGES.map(range => <button key={range} type="button" aria-pressed={days === range}
          onClick={() => { setState(s => ({ ...s, status: "loading" })); setDays(range); }}
          className={`rounded-md px-3 py-1 text-sm ${days === range ? "bg-indigo-600 text-white" : "text-slate-300 hover:bg-slate-800"}`}>{range} days</button>)}
      </div>
    </div>

    {state.status === "error" && <p role="alert" className="text-rose-300">{state.error} <button type="button" className="text-indigo-300" onClick={() => setRetry(n => n + 1)}>Retry</button></p>}
    {!usage && state.status === "loading" && <div className="h-64 animate-pulse rounded-xl bg-slate-900/60" />}

    {usage && <>
      <div className={`grid grid-cols-2 gap-4 lg:grid-cols-4 ${state.status === "loading" ? "opacity-60" : ""}`}>
        <Tile label="Requests today" value={fmt(usage.today)} />
        <Tile label="This month" value={fmt(usage.month)} />
        <Tile label={`Last ${usage.days} days`} value={fmt(usage.period)} />
        <Tile label="Error rate" value={`${usage.errorRate}%`} note="4xx and 5xx responses" />
      </div>

      <div className="rounded-xl border border-slate-700/50 bg-[#0d1526] p-5">
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-white">Requests per day</h3>
          <button type="button" className="text-xs text-indigo-300 hover:text-indigo-200" onClick={() => setAsTable(v => !v)}>
            {asTable ? "Show chart" : "Show as table"}
          </button>
        </div>
        {asTable ? (
          <div className="max-h-72 overflow-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-slate-400"><tr><th className="py-1">Day</th><th>Total</th><th>Successful</th><th>Refused / client errors</th><th>Server errors</th></tr></thead>
              <tbody className="text-slate-300">
                {[...usage.daily].reverse().map(row => <tr key={row.day} className="border-t border-slate-800">
                  <td className="py-1">{dayLabel(row.day, { year: "numeric", month: "short", day: "numeric" })}</td>
                  <td>{fmt(row.total)}</td><td>{fmt(row.success)}</td><td>{fmt(row.clientErrors)}</td><td>{fmt(row.serverErrors)}</td>
                </tr>)}
              </tbody>
            </table>
          </div>
        ) : <DailyChart rows={usage.daily} />}
      </div>

      <div className="rounded-xl border border-slate-700/50 bg-[#0d1526] p-5">
        <h3 className="text-sm font-semibold text-white">By API key</h3>
        {usage.keys.length === 0 ? <p className="mt-3 text-sm text-slate-500">No requests in this period.</p> :
          <table className="mt-3 w-full text-left text-sm">
            <thead className="text-xs text-slate-400"><tr><th className="py-1">Key</th><th>Today</th><th>This month</th><th>Last {usage.days} days</th></tr></thead>
            <tbody className="text-slate-300">
              {usage.keys.map(key => <tr key={key.keyId} className="border-t border-slate-800">
                <td className="py-1.5">{key.keyName || `Key ${key.keyId.slice(0, 6)}…`}</td><td>{fmt(key.today)}</td><td>{fmt(key.month)}</td><td>{fmt(key.period)}</td>
              </tr>)}
            </tbody>
          </table>}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Breakdown title="By endpoint" rows={Object.entries(usage.endpoints).sort((a, b) => b[1] - a[1]).map(([name, n]) => [`/${name}`, n])} />
        <Breakdown title="By status code" rows={Object.entries(usage.codes).sort((a, b) => b[1] - a[1])
          .map(([code, n]) => [`${code}${STATUS_TEXT[code] ? ` · ${STATUS_TEXT[code]}` : ""}`, n])} />
      </div>
    </>}
  </section>;
}
