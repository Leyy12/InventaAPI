// Every limit, from the same file the API enforces (functions/system-limits.mjs).
// Shown on the pricing section, in the API docs and on Plan & Billing.
import { LIMITS } from "../../../../functions/system-limits.mjs";

type PlanId = keyof typeof LIMITS.plans;
const PLAN_IDS: PlanId[] = ["free_trial", "pro", "pro_max", "payg"];
const fmt = (n: number) => n.toLocaleString("en-US");
const per = (seconds: number) => seconds === 60 ? "minute" : `${seconds / 60} minutes`;
const peso = (centavos: number) => `₱${fmt(centavos / 100)}`;
const mb = (bytes: number) => `${bytes / (1024 * 1024)} MB`;

export function planLimitRows() {
  const p = LIMITS.plans;
  return [
    { label: "Length", values: [`${p.free_trial.days} days`, "Monthly", "Monthly", "No expiry (prepaid)"] },
    { label: "API keys", values: PLAN_IDS.map(id => String(p[id].apiKeys)) },
    { label: "Products on the key", values: PLAN_IDS.map(id => `Up to ${fmt(p[id].maxProducts)}`) },
    { label: "Products delivered per month", values: ["No allowance used", `${fmt(p.pro.monthlyProducts)}`, `${fmt(p.pro_max.monthlyProducts)} (shared by ${p.pro_max.segments} segments)`,
      `As many as your balance pays for (${peso(p.payg.pricePerThousandCentavos)} per 1,000)`] },
    { label: "Price", values: ["Free", "₱500\u00a0/\u00a0month", "₱1,300\u00a0/\u00a0month", `Top up from ${peso(p.payg.topUpCentavos[0])}`] },
  ];
}

export function everyPlanLimits() {
  const daas = LIMITS.rateLimits.find(r => r.id === "daas_ip")!;
  const app = LIMITS.rateLimits.find(r => r.id === "app_ip")!;
  return [
    `Product API: ${fmt(daas.max)} requests per ${per(daas.windowSeconds)} per IP address.`,
    `Dashboard: ${fmt(app.max)} requests per ${per(app.windowSeconds)} per IP address.`,
    `The same request repeated within ${LIMITS.requests.repeatWindowSeconds} seconds reuses the first answer and is not counted again.`,
    `Request body: up to ${mb(LIMITS.requests.maxBodyBytes)}.`,
    "Past a limit the API answers 429 with the limit, when it resets, and a Retry-After header. Email warnings are sent at 80% and 100% of the monthly allowance.",
    `Pay as you go: an empty balance answers 402; an optional monthly spending cap answers 429. Emails at ${LIMITS.plans.payg.lowBalancePercent}% of your last top-up and when the balance runs out.`,
  ];
}

export default function PlanLimits({ currentPlan, title = "Plan limits", className = "" }: { currentPlan?: PlanId | null; title?: string; className?: string }) {
  const rows = planLimitRows();
  return <section aria-labelledby="plan-limits-title" className={`rounded-2xl border border-slate-700/70 bg-[#0d1526] p-5 sm:p-6 ${className}`}>
    <h2 id="plan-limits-title" className="text-lg font-semibold text-white">{title}</h2>
    <div className="mt-4 overflow-x-auto">
      <table className="w-full min-w-[640px] text-left text-sm">
        <thead>
          <tr className="text-xs text-slate-400">
            <th scope="col" className="py-2 pr-4 font-medium"><span className="sr-only">Limit</span></th>
            {PLAN_IDS.map(id => <th key={id} scope="col" className={`py-2 pr-4 font-semibold ${currentPlan === id ? "text-emerald-300" : "text-slate-200"}`}>
              {LIMITS.plans[id].name}{currentPlan === id && <span className="ml-2 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] text-emerald-300">Your plan</span>}
            </th>)}
          </tr>
        </thead>
        <tbody className="text-slate-300">
          {rows.map(row => <tr key={row.label} className="border-t border-slate-800">
            <th scope="row" className="py-2 pr-4 font-normal text-slate-400">{row.label}</th>
            {row.values.map((value, i) => <td key={PLAN_IDS[i]} className={`py-2 pr-4 ${currentPlan === PLAN_IDS[i] ? "text-white" : ""}`}>{value}</td>)}
          </tr>)}
        </tbody>
      </table>
    </div>
    <p className="mt-4 text-xs font-semibold uppercase tracking-wide text-slate-400">Every plan</p>
    <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-slate-400">
      {everyPlanLimits().map(text => <li key={text}>{text}</li>)}
    </ul>
  </section>;
}
