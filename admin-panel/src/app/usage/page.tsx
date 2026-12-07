"use client";
// Admin → API Usage: request counts of every account (GET /api/v1/admin/usage), from
// api_usage_daily. The same numbers each customer sees on Analytics → API usage.
import { useEffect, useMemo, useState } from "react";
import { Activity, ArrowDown, ArrowUp, Search } from "lucide-react";
import { useAdminAuth } from "@/lib/supabase/admin-auth-context";

interface DayRow { day: string; total: number; success: number; clientErrors: number; serverErrors: number }
interface AccountRow {
  userId: string; name: string | null; email: string | null; plan: string | null; deleted: boolean;
  today: number; month: number; period: number; errors: number; refused: number; errorRate: number; keys: number; lastDay: string | null;
}
interface AdminUsage {
  days: number; since: string; today: number; month: number; period: number; errorRate: number;
  daily: DayRow[]; endpoints: Record<string, number>; codes: Record<string, number>;
  accounts: AccountRow[]; accountCount: number; truncated: boolean;
}

const API_BASE = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5002";
const RANGES = [7, 30, 90] as const;
const fmt = (n: number) => n.toLocaleString("en-US");
const dayLabel = (day: string, opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" }) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", { ...opts, timeZone: "UTC" });
const PLAN_LABELS: Record<string, string> = { free_trial: "Free Trial", trial: "Free Trial", pro: "Pro", pro_max: "Pro Max", free: "Free" };
const planLabel = (plan: string | null) => (plan ? PLAN_LABELS[plan.toLowerCase()] || plan : "—");
const STATUS_TEXT: Record<string, string> = { 200: "OK", 400: "Bad request", 401: "Unauthorized", 403: "Forbidden", 404: "Not found",
  429: "Allowance / rate limit", 500: "Server error", 503: "Unavailable" };

type SortKey = "account" | "today" | "month" | "period" | "errorRate" | "lastDay";

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return <div className="glass-card rounded-xl border border-white/5 p-5">
    <p className="text-sm text-slate-400">{label}</p>
    <p className="mt-2 text-2xl font-semibold text-white">{value}</p>
    {note && <p className="mt-1 text-xs text-slate-500">{note}</p>}
  </div>;
}

// One series (requests per day, all accounts): bars from the baseline, 2px gaps, hover tooltip.
function DailyChart({ rows }: { rows: DayRow[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...rows.map(r => r.total));
  const ticks = [max, Math.round(max / 2), 0];
  const every = Math.ceil(rows.length / 7);
  const active = hover === null ? null : rows[hover];
  return <div className="relative">
    <div className="flex gap-3">
      <div className="flex h-48 flex-col justify-between text-right text-[11px] leading-none text-slate-500" aria-hidden="true">
        {ticks.map((t, i) => <span key={`${t}-${i}`}>{fmt(t)}</span>)}
      </div>
      <div className="relative flex-1">
        <div className="pointer-events-none absolute inset-x-0 top-0 flex h-48 flex-col justify-between" aria-hidden="true">
          {ticks.map((t, i) => <div key={`${t}-${i}`} className="h-0 border-t border-slate-800" />)}
        </div>
        <div className="relative flex h-48 items-end gap-[2px]" role="img"
          aria-label={`Requests per day, all accounts, ${rows[0] ? dayLabel(rows[0].day) : ""} to ${rows.at(-1) ? dayLabel(rows.at(-1)!.day) : ""}`}
          onMouseLeave={() => setHover(null)}>
          {rows.map((row, i) => (
            <div key={row.day} className="flex h-full flex-1 items-end" onMouseEnter={() => setHover(i)}
              onFocus={() => setHover(i)} onBlur={() => setHover(null)} tabIndex={0} aria-label={`${dayLabel(row.day)}: ${fmt(row.total)} requests`}>
              <div className={`w-full rounded-t-[4px] transition-colors ${hover === i ? "bg-indigo-300" : "bg-indigo-500"}`}
                style={{ height: row.total ? `${Math.max(2, (row.total / max) * 100)}%` : "0" }} />
            </div>
          ))}
        </div>
        <div className="mt-1 flex gap-[2px] text-[11px] text-slate-500" aria-hidden="true">
          {rows.map((row, i) => <span key={row.day} className="flex-1 overflow-visible whitespace-nowrap text-center">{i % every === 0 ? dayLabel(row.day) : ""}</span>)}
        </div>
        {active && hover !== null && (
          <div className="pointer-events-none absolute top-1 z-10 w-48 -translate-x-1/2 rounded-lg border border-slate-700 bg-slate-900 p-3 text-xs shadow-xl"
            style={{ left: `${Math.min(88, Math.max(12, ((hover + 0.5) / rows.length) * 100))}%` }}>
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
  return <div className="glass-card rounded-xl border border-white/5 p-5">
    <h3 className="text-sm font-semibold text-white">{title}</h3>
    {rows.length === 0 ? <p className="mt-3 text-sm text-slate-500">No requests in this period.</p> :
      <ul className="mt-3 space-y-2">
        {rows.map(([label, n]) => <li key={label}>
          <div className="flex justify-between text-sm"><span className="text-slate-300">{label}</span><span className="text-slate-400">{fmt(n)}</span></div>
          <div className="mt-1 h-1.5 rounded-full bg-slate-800"><div className="h-1.5 rounded-full bg-indigo-500" style={{ width: `${(n / total) * 100}%` }} /></div>
        </li>)}
      </ul>}
  </div>;
}

export default function AdminUsagePage() {
  const { user } = useAdminAuth();
  const [days, setDays] = useState<number>(30);
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<{ status: "loading" | "ready" | "error"; usage: AdminUsage | null; error?: string }>({ status: "loading", usage: null });
  const [asTable, setAsTable] = useState(false);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "period", desc: true });

  useEffect(() => {
    if (!user) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${API_BASE}/api/v1/admin/usage?days=${days}`, { cache: "no-store",
          headers: { Authorization: `Bearer ${await user.getIdToken()}` }, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]) });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.message || data.error || "Usage is unavailable right now.");
        setState({ status: "ready", usage: data as AdminUsage });
      } catch (error) {
        if (!controller.signal.aborted) setState({ status: "error", usage: null, error: error instanceof Error ? error.message : "Usage is unavailable right now." });
      }
    })();
    return () => controller.abort();
  }, [user, days, retry]);

  const usage = state.usage;
  const accounts = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const rows = (usage?.accounts || []).filter(row => !needle
      || [row.name, row.email, row.userId, planLabel(row.plan)].some(value => value?.toLowerCase().includes(needle)));
    const value = (row: AccountRow): string | number => sort.key === "account" ? (row.name || row.email || row.userId).toLowerCase()
      : sort.key === "lastDay" ? row.lastDay || "" : row[sort.key];
    return [...rows].sort((a, b) => {
      const x = value(a), y = value(b);
      const order = x < y ? -1 : x > y ? 1 : 0;
      return sort.desc ? -order : order;
    });
  }, [usage, query, sort]);
  const active = (usage?.accounts || []).filter(row => row.today > 0).length;

  const header = (key: SortKey, label: string, right = true) => {
    const on = sort.key === key;
    const Icon = sort.desc ? ArrowDown : ArrowUp;
    return <th scope="col" aria-sort={on ? (sort.desc ? "descending" : "ascending") : "none"} className={`px-4 py-3 font-semibold ${right ? "text-right" : "text-left"}`}>
      <button type="button" onClick={() => setSort(current => ({ key, desc: current.key === key ? !current.desc : key !== "account" }))}
        className={`inline-flex items-center gap-1 uppercase tracking-wider hover:text-slate-200 ${on ? "text-slate-200" : ""}`}>
        {label}{on && <Icon className="h-3 w-3" aria-hidden="true" />}
      </button>
    </th>;
  };

  return <div className="w-full px-6 max-sm:px-0 lg:px-8 space-y-6 pb-10 animate-fadeIn">
    <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
      <div>
        <h1 className="mb-2 flex items-center gap-3 text-3xl font-bold tracking-tight text-white">
          <Activity className="h-8 w-8 text-indigo-500" /> API Usage
        </h1>
        <p className="text-slate-400">Requests made with every account&apos;s API keys (UTC days). Refused requests (401, 403, 429) are counted too.</p>
      </div>
      <div className="flex gap-1 self-start rounded-lg border border-slate-700 p-1 md:self-auto" role="group" aria-label="Time range">
        {RANGES.map(range => <button key={range} type="button" aria-pressed={days === range}
          onClick={() => { setState(s => ({ ...s, status: "loading" })); setDays(range); }}
          className={`rounded-md px-3 py-1 text-sm ${days === range ? "bg-indigo-600 text-white" : "text-slate-300 hover:bg-slate-800"}`}>{range} days</button>)}
      </div>
    </div>

    {state.status === "error" && <p role="alert" className="text-rose-300">{state.error} <button type="button" className="text-indigo-300" onClick={() => { setState(s => ({ ...s, status: "loading" })); setRetry(n => n + 1); }}>Retry</button></p>}
    {!usage && state.status === "loading" && <div className="h-64 animate-pulse rounded-xl bg-slate-900/60" />}

    {usage && <div className={`space-y-6 ${state.status === "loading" ? "opacity-60" : ""}`}>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
        <Tile label="Requests today" value={fmt(usage.today)} note={`${fmt(active)} account${active === 1 ? "" : "s"} active today`} />
        <Tile label="This month" value={fmt(usage.month)} />
        <Tile label={`Last ${usage.days} days`} value={fmt(usage.period)} />
        <Tile label="Accounts with requests" value={fmt(usage.accountCount)} note={`in the last ${usage.days} days`} />
        <Tile label="Error rate" value={`${usage.errorRate}%`} note="4xx and 5xx responses" />
      </div>

      <div className="glass-card rounded-xl border border-white/5 p-5">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-white">Requests per day, all accounts</h2>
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

      <div className="glass-card overflow-hidden rounded-xl border border-white/5">
        <div className="flex flex-col items-center justify-between gap-4 border-b border-slate-800 bg-slate-900/50 p-4 md:flex-row">
          <h2 className="self-start text-sm font-semibold text-white md:self-auto">By account</h2>
          <div className="relative w-full md:w-80">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" aria-hidden="true" />
            <input type="search" value={query} onChange={e => setQuery(e.target.value)} aria-label="Search accounts"
              placeholder="Search by name, email or plan..."
              className="w-full rounded-lg border border-slate-700 bg-slate-800/60 py-2 pl-9 pr-3 text-sm text-slate-200 placeholder:text-slate-500 focus:border-indigo-500/70 focus:outline-none" />
          </div>
        </div>
        {usage.accounts.length === 0 ? <p className="p-6 text-sm text-slate-500">No account made a request in this period.</p> :
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-900/40 text-xs uppercase tracking-wider text-slate-400">
                <tr>
                  {header("account", "Account", false)}
                  <th scope="col" className="px-4 py-3 text-left font-semibold">Plan</th>
                  {header("today", "Today")}
                  {header("month", "This month")}
                  {header("period", `Last ${usage.days} days`)}
                  {header("errorRate", "Error rate")}
                  <th scope="col" className="px-4 py-3 text-right font-semibold">Keys</th>
                  {header("lastDay", "Last request")}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 text-slate-300">
                {accounts.map(row => <tr key={row.userId} className="hover:bg-slate-800/30">
                  <td className="px-4 py-3">
                    <p className="font-medium text-white">{row.name || row.email || "Unnamed account"}{row.deleted && <span className="ml-2 rounded bg-slate-700/60 px-1.5 py-0.5 text-[10px] text-slate-300">Deleted</span>}</p>
                    <p className="text-xs text-slate-500">{row.name && row.email ? row.email : `ID ${row.userId.slice(0, 8)}…`}</p>
                  </td>
                  <td className="px-4 py-3">{planLabel(row.plan)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{fmt(row.today)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{fmt(row.month)}</td>
                  <td className="px-4 py-3 text-right font-medium tabular-nums text-white">{fmt(row.period)}</td>
                  <td className="px-4 py-3 text-right tabular-nums" title={`${fmt(row.errors)} errors, ${fmt(row.refused)} refused (401/403/429)`}>{row.errorRate}%</td>
                  <td className="px-4 py-3 text-right tabular-nums">{fmt(row.keys)}</td>
                  <td className="px-4 py-3 text-right whitespace-nowrap">{row.lastDay ? dayLabel(row.lastDay, { year: "numeric", month: "short", day: "numeric" }) : "—"}</td>
                </tr>)}
                {accounts.length === 0 && <tr><td colSpan={8} className="px-4 py-6 text-center text-slate-500">No account matches &ldquo;{query}&rdquo;.</td></tr>}
              </tbody>
            </table>
          </div>}
        {usage.truncated && <p className="border-t border-slate-800 p-3 text-xs text-amber-300">Showing the {fmt(usage.accounts.length)} busiest accounts. The totals above include every account.</p>}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Breakdown title="By endpoint" rows={Object.entries(usage.endpoints).sort((a, b) => b[1] - a[1]).map(([name, n]) => [`/${name}`, n])} />
        <Breakdown title="By status code" rows={Object.entries(usage.codes).sort((a, b) => b[1] - a[1])
          .map(([code, n]) => [`${code}${STATUS_TEXT[code] ? ` · ${STATUS_TEXT[code]}` : ""}`, n])} />
      </div>
    </div>}
  </div>;
}
