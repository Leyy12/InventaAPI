"use client";

import { Plus, Store, Trash2 } from "lucide-react";

// Where a product is sold: store, branch, location, store type and that store's stock.
// The API checks every value again (services/catalog-contract.js validateStores).
export const STORE_TYPES = [
  { value: "supermarket", label: "Supermarket" },
  { value: "convenience", label: "Convenience store" },
  { value: "pharmacy", label: "Pharmacy" },
  { value: "hardware", label: "Hardware store" },
  { value: "membership", label: "Membership / warehouse store" },
] as const;
export const MAX_STORES = 50;

export interface ProductStore { store: string; branch?: string; location?: string; storeType?: string; stock?: number }
export interface StoreRow { store: string; branch: string; location: string; storeType: string; stock: string }

export const toStoreRows = (stores: ProductStore[] | undefined): StoreRow[] =>
  (Array.isArray(stores) ? stores : []).map(s => ({ store: s.store ?? "", branch: s.branch ?? "", location: s.location ?? "",
    storeType: s.storeType ?? "", stock: s.stock === undefined || s.stock === null ? "" : String(s.stock) }));

// Rows left completely blank are dropped. Returns an error message for the first row
// that can't be saved, so the form can say which one to fix.
export function storesPayload(rows: StoreRow[]): { stores: ProductStore[]; error: string } {
  const stores: ProductStore[] = [];
  const seen = new Set<string>();
  for (const [index, row] of rows.entries()) {
    const at = `Store ${index + 1}`;
    const store = row.store.trim(), branch = row.branch.trim(), location = row.location.trim(), stock = row.stock.trim();
    if (!store && !branch && !location && !row.storeType && !stock) continue;
    if (!store) return { stores, error: `${at}: enter the store name.` };
    if (stock && !/^\d{1,9}$/u.test(stock)) return { stores, error: `${at}: stock must be a whole number of 0 or more.` };
    const key = `${store.toLowerCase()}|${branch.toLowerCase()}`;
    if (seen.has(key)) return { stores, error: `${at}: ${store}${branch ? ` (${branch})` : ""} is listed twice.` };
    seen.add(key);
    stores.push({ store, ...(branch ? { branch } : {}), ...(location ? { location } : {}),
      ...(row.storeType ? { storeType: row.storeType } : {}), ...(stock ? { stock: Number(stock) } : {}) });
  }
  return { stores, error: "" };
}

const emptyRow: StoreRow = { store: "", branch: "", location: "", storeType: "", stock: "" };

export function StoresEditor({ rows, onChange, disabled = false }: { rows: StoreRow[]; onChange: (rows: StoreRow[]) => void; disabled?: boolean }) {
  const inputCls = "w-full bg-slate-800/70 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-indigo-500/70 focus:ring-1 focus:ring-indigo-500/20 transition-colors";
  const labelCls = "block text-[10px] font-semibold text-slate-500 uppercase tracking-wider";
  const update = (i: number, field: keyof StoreRow, value: string) => onChange(rows.map((row, idx) => (idx === i ? { ...row, [field]: value } : row)));
  const grid = "grid gap-2 sm:grid-cols-[1.2fr_1fr_1.2fr_150px_80px_32px] grid-cols-2";

  return (
    <div>
      <div className="flex items-center justify-between mb-3">
        <div>
          <p className={labelCls}>Stores</p>
          <p className="text-[11px] text-slate-500 mt-0.5">Where this product is sold, and each store&apos;s stock. Optional.</p>
        </div>
        <button type="button" disabled={disabled || rows.length >= MAX_STORES} onClick={() => onChange([...rows, { ...emptyRow }])}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium text-indigo-400 border border-indigo-500/30 hover:bg-indigo-500/10 transition-colors disabled:opacity-40">
          <Plus className="w-3 h-3" /> Add Store
        </button>
      </div>
      <div className="rounded-xl border border-slate-800 overflow-hidden">
        <div className={`hidden sm:grid bg-slate-800/60 px-3 py-2 ${grid}`}>
          {["Store *", "Branch", "Location", "Store type", "Stock", ""].map(h => <p key={h} className={labelCls}>{h}</p>)}
        </div>
        <div className="divide-y divide-slate-800/60">
          {rows.length === 0 && (
            <p className="flex items-center justify-center gap-2 text-xs text-slate-600 py-4"><Store className="w-3.5 h-3.5" /> No stores listed.</p>
          )}
          {rows.map((row, i) => (
            <div key={i} className={`px-3 py-2 items-center ${grid}`}>
              <input aria-label={`Store ${i + 1} name`} value={row.store} onChange={e => update(i, "store", e.target.value)}
                placeholder="e.g. SM Supermarket" maxLength={120} disabled={disabled} className={inputCls + " col-span-2 sm:col-span-1"} />
              <input aria-label={`Store ${i + 1} branch`} value={row.branch} onChange={e => update(i, "branch", e.target.value)}
                placeholder="e.g. Makati" maxLength={120} disabled={disabled} className={inputCls} />
              <input aria-label={`Store ${i + 1} location`} value={row.location} onChange={e => update(i, "location", e.target.value)}
                placeholder="e.g. Makati City" maxLength={200} disabled={disabled} className={inputCls} />
              <select aria-label={`Store ${i + 1} type`} value={row.storeType} onChange={e => update(i, "storeType", e.target.value)}
                disabled={disabled} className={inputCls}>
                <option value="">— Type —</option>
                {STORE_TYPES.map(type => <option key={type.value} value={type.value}>{type.label}</option>)}
              </select>
              <input aria-label={`Store ${i + 1} stock`} value={row.stock} onChange={e => update(i, "stock", e.target.value.replace(/[^\d]/gu, ""))}
                inputMode="numeric" placeholder="0" maxLength={9} disabled={disabled} className={inputCls} />
              <button type="button" aria-label={`Remove store ${i + 1}`} disabled={disabled} onClick={() => onChange(rows.filter((_, idx) => idx !== i))}
                className="justify-self-end p-1.5 rounded-md text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 transition-colors">
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
