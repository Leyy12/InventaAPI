"use client";
import { normalizeProductImageUrl, productImageSource, showProductImageFallback } from '@/lib/product-image-url';
import { catalogCsv } from '@/lib/catalog-csv';
import ProductImageField from '@/components/products/ProductImageField';
import { appAlert, appConfirm } from '@/components/shared/AppDialog';
import VariantPhotoCell, { clearVariantPhoto, pickVariantPhoto, withUploadedVariantPhotos, type VariantPhotoFields } from '@/components/products/VariantPhotoCell';
import { uploadProductImage, type MediaUpload } from '@/lib/product-media-client';
import { StoresEditor, STORE_TYPES, storesPayload, toStoreRows, type ProductStore, type StoreRow } from '@/components/products/StoresEditor';

import { useState, useEffect, useMemo, useId, useRef } from "react";
import {
  Package, Pencil, Search, Download, Upload,
  Eye, RotateCcw, X, ShoppingCart, Wrench, Pill, Layers,
  FolderArchive, ChevronDown, ChevronLeft, ChevronRight, Plus, Trash2, Save, Loader2, AlertTriangle, Archive, ImageOff,
  type LucideIcon
} from "lucide-react";
import { collection, getDocs } from "@/lib/data/data-client";
import { catalogRequest, brandNameWarning } from "@/lib/catalog-client";
import { db, auth } from "@/lib/supabase/config";
import ImportCsvModal from "@/components/admin/ImportCsvModal";
import MergeDuplicatesModal from "@/components/admin/MergeDuplicatesModal";
import ManualMergeModal from "@/components/admin/ManualMergeModal";

// ─── Types ────────────────────────────────────────────────────────────────────
export interface ProductVariant {
  flavor?: string;
  size?: string;
  dosage?: string;
  form?: string;
  specs?: string;
  dimensions?: string;
  value?: string;
  sku?: string;
  expirationDate?: string; // YYYY-MM-DD
  image_url?: string; // this variant's own photo (e.g. one per flavor)
  image_asset_id?: string;
  _file?: VariantPhotoFields['_file']; // photo picked in the form, uploaded on save
}

// Returns true if a variant expires within 30 days from today
const isExpiringSoon = (dateStr?: string): boolean => {
  if (!dateStr) return false;
  const exp = new Date(dateStr);
  const now = new Date();
  const diff = exp.getTime() - now.getTime();
  return diff > 0 && diff <= 30 * 24 * 60 * 60 * 1000;
};

// Returns true if any variant of a product expires within 30 days
const hasExpiryWarning = (p: Product): boolean =>
  (p.variants ?? []).some(v => isExpiringSoon(v.expirationDate));

// Returns true if category should show expiry date field
const categoryNeedsExpiry = (cat: string): boolean => {
  const c = cat.toLowerCase();
  return c.includes("grocery") || c.includes("food") || c.includes("snack") ||
    c.includes("beverage") || c.includes("drink") || c.includes("dairy") ||
    c.includes("medicine") || c.includes("pharma") || c.includes("first aid") ||
    c.includes("cold") || c.includes("flu") || c.includes("pain") ||
    c.includes("canned") || c.includes("instant") || c.includes("milk");
};

export interface Product {
  id: string;
  catalogRevision?: number;
  name?: string;
  brand?: string;
  product?: string;
  category?: string;
  segment?: string;
  size?: string;
  flavor?: string;
  dosage?: string;
  form?: string;
  specs?: string;
  dimensions?: string;
  variant?: string;
  image_url?: string;
  image?: string;
  description?: string;
  is_active?: boolean;
  status?: string;
  createdAt?: any;
  updatedAt?: any;
  variants?: ProductVariant[];
  sku?: string;
  stores?: ProductStore[];
  attributes?: { brand?: string; flavor?: string; size?: string; variant?: string };
}

type VariantFieldKey = "flavor" | "size" | "dosage" | "form" | "specs" | "dimensions";

const SEGMENT_FIELD_PAIRS: Record<string, [VariantFieldKey, VariantFieldKey]> = {
  Grocery: ["flavor", "size"],
  Pharmacy: ["dosage", "form"],
  Hardware: ["specs", "dimensions"],
};

const FIELD_META: Record<VariantFieldKey, { label: string; placeholder: string; tableLabel: string }> = {
  flavor: { label: "Flavor", placeholder: "e.g. Cheese", tableLabel: "FLAVOR" },
  size: { label: "Size", placeholder: "e.g. 85g", tableLabel: "SIZE" },
  dosage: { label: "Dosage", placeholder: "e.g. 500mg", tableLabel: "DOSAGE" },
  form: { label: "Form", placeholder: "e.g. Tablet", tableLabel: "FORM" },
  specs: { label: "Specs", placeholder: "e.g. 400W", tableLabel: "SPECS" },
  dimensions: { label: "Dimensions", placeholder: "e.g. 10x5x3 in", tableLabel: "DIMENSIONS" },
};


const getSegmentPair = (segment?: string): [VariantFieldKey, VariantFieldKey] =>
  SEGMENT_FIELD_PAIRS[segment || ""] || SEGMENT_FIELD_PAIRS.Grocery;

// The form shows segment labels (Specs/Dimensions, Dosage/Form) but always edits the
// stored variant fields, flavor and size: every product keeps its variants there and
// customers' API keys pick variants by flavor + size.
const getSegmentFields = (segment?: string) => {
  const [a, b] = getSegmentPair(segment);
  return { field1: { ...FIELD_META[a], key: "flavor" as const }, field2: { ...FIELD_META[b], key: "size" as const } };
};



const getAttrValues = (p: Product, keys: VariantFieldKey[], legacy?: "value"): string[] => {
  const pick = (v: ProductVariant): string =>
    keys.map(k => (v[k] as string)).find(v2 => v2) || (legacy ? (v[legacy] || "") : "") || "";
  const list: string[] = [];
  if (p.variants?.length) {
    list.push(...p.variants.map(pick));
  } else {
    const root = keys.map(k => (p as any)[k]).find(Boolean) || (p.variant || p.attributes?.variant || "");
    if (root) list.push(String(root));
    const attrsRoot = keys.map(k => (p.attributes as any)?.[k]).find(Boolean);
    if (attrsRoot) list.push(String(attrsRoot));
  }
  return [...new Set(list.filter(Boolean))];
};

const getAttr2 = (p: Product): string[] => {
  const [, b] = getSegmentPair(p.segment);
  return getAttrValues(p, [b, "size"]);
};

const getAttr1 = (p: Product): string[] => {
  const [a] = getSegmentPair(p.segment);
  const values = getAttrValues(p, [a, "flavor"], "value");
  const sizes = getAttr2(p);
  return values.filter(v => !sizes.includes(v));
};

// ─── Helpers ──────────────────────────────────────────────────────────────────
const getProductName = (p: Product) => p.name || p.product || "Unnamed Product";
const getBrand = (p: Product) => p.brand || p.attributes?.brand || "";
const getStatus = (p: Product) => p.status || (p.is_active === false ? "Archived" : "Active");

const getFlavors = (p: Product): string[] => {
  const list: string[] = [];
  if (p.variants?.length) {
    list.push(...p.variants.map(v => v.flavor || v.value || ""));
  } else {
    if (p.flavor) list.push(p.flavor);
    if (p.variant) list.push(p.variant);
    if (p.attributes?.flavor) list.push(p.attributes.flavor);
    if (p.attributes?.variant) list.push(p.attributes.variant);
  }
  const sizes = getSizes(p);
  return [...new Set(list.filter(Boolean).filter(f => !sizes.includes(f)))];
};

const getSizes = (p: Product): string[] => {
  const list: string[] = [];
  if (p.variants?.length) {
    list.push(...p.variants.map(v => v.size || ""));
  } else {
    if (p.size) list.push(p.size);
    if (p.attributes?.size) list.push(p.attributes.size);
  }
  return [...new Set(list.filter(Boolean))];
};



const segmentStyle = (seg?: string) => {
  if (seg === "Grocery") return "bg-blue-500/10 text-blue-400 border-blue-500/20";
  if (seg === "Hardware") return "bg-orange-500/10 text-orange-400 border-orange-500/20";
  if (seg === "Pharmacy") return "bg-emerald-500/10 text-emerald-400 border-emerald-500/20";
  return "bg-slate-700/50 text-slate-400 border-slate-600/50";
};

const exportCSV = (data: Product[], fileName = "master_catalog.csv") => {
  if (!data.length) return;
  const csv = catalogCsv(data.map(p => [getProductName(p), getBrand(p), p.segment || '', p.category || '',
    getFlavors(p).join(', '), getSizes(p).join(', '), getStatus(p), productImageSource(p)]));
  const a = Object.assign(document.createElement("a"), {
    href: URL.createObjectURL(new Blob([csv], { type: "text/csv" })),
    download: fileName
  });
  a.click();
  URL.revokeObjectURL(a.href);
};

// ─── Variant values ──────────────────────────────────────────────────────────
// Each value on its own chip. Long lists show the first few with "Show all (N)",
// which opens inside the row so nothing is cut off.
const VALUES_SHOWN = 2;
function VariantValues({ items, mono = false }: { items: string[]; mono?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!items.length) return <span className="text-[13px] text-slate-600">—</span>;
  const shown = open ? items : items.slice(0, VALUES_SHOWN);
  const hidden = items.length - VALUES_SHOWN;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {shown.map((item, i) => (
        <span key={`${item}-${i}`} title={item}
          className={`max-w-[10rem] truncate rounded-md bg-slate-800/80 px-2 py-0.5 text-[12px] leading-5 text-slate-200 ${mono ? "tabular-nums" : ""}`}>
          {item}
        </span>
      ))}
      {hidden > 0 && (
        <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open}
          className="rounded-md px-1.5 py-0.5 text-[12px] font-medium text-indigo-300 hover:bg-indigo-500/10 hover:text-indigo-200">
          {open ? "Show less" : `+${hidden} more`}
        </button>
      )}
    </div>
  );
}

// ─── Status Badge ─────────────────────────────────────────────────────────────
function StatusBadge({ status }: { status: string }) {
  const cfg: Record<string, { bg: string; dot: string }> = {
    Active: { bg: "bg-emerald-500/10 text-emerald-400 border-emerald-500/25", dot: "bg-emerald-400" },
    Archived: { bg: "bg-slate-500/15 text-slate-400 border-slate-500/25", dot: "bg-slate-400" },
    Pending: { bg: "bg-amber-500/10 text-amber-400 border-amber-500/25", dot: "bg-amber-400" },
    Rejected: { bg: "bg-red-500/10 text-red-400 border-red-500/25", dot: "bg-red-400" },
  };
  const c = cfg[status] ?? cfg.Active;
  return (
    <span className={`inline-flex items-center gap-1.5 text-[11px] px-2 py-0.5 rounded-full border font-semibold whitespace-nowrap ${c.bg}`}>
      <span className={`w-1.5 h-1.5 rounded-full ${c.dot}`} />
      {status}
    </span>
  );
}

// ─── View Detail Modal ────────────────────────────────────────────────────────
function ViewModal({ product, onClose }: { product: Product; onClose: () => void }) {
  // Read-only window: Escape closes it (Edit and Add keep typed changes, so they don't).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const [attr1Key, attr2Key] = getSegmentPair(product.segment);
  const attr1 = getAttr1(product);
  const attr1Label = FIELD_META[attr1Key].label;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/85 backdrop-blur-md">
      <div className="w-full max-w-2xl max-h-[90vh] flex flex-col rounded-2xl border border-slate-700/80 bg-slate-900 shadow-2xl shadow-black/50 overflow-hidden">
        {/* Modal Header */}
        <div className="flex items-start justify-between p-5 border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-3">
            <div key={productImageSource(product)} className="relative w-14 h-14 shrink-0">
              {productImageSource(product) ? (
                <img src={productImageSource(product)} alt={product.name}
                  referrerPolicy="no-referrer" onError={showProductImageFallback}
                  className="w-14 h-14 rounded-xl object-cover border border-white/10" />
              ) : null}
              <div className={`absolute inset-0 w-14 h-14 rounded-xl bg-slate-800 flex items-center justify-center border border-white/10 ${productImageSource(product) ? 'hidden' : ''}`}>
                <Package className="w-7 h-7 text-slate-600" />
              </div>
            </div>
            <div>
              <h2 className="text-base font-bold text-white leading-snug">{getProductName(product)}</h2>
              {getBrand(product) && <p className="text-xs text-indigo-400 mt-0.5">{getBrand(product)}</p>}
              <div className="mt-1.5 flex gap-1.5">
                <StatusBadge status={getStatus(product)} />
                {product.segment && (
                  <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${segmentStyle(product.segment)}`}>
                    {product.segment}
                  </span>
                )}
              </div>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-500 hover:text-slate-300 transition-colors">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Key info */}
          <div className="grid grid-cols-2 gap-2.5">
            {[
              ["Category", product.category, false],
              ["Variants", `${product.variants?.length ?? 0}`, false],
              ["SKU", product.sku, false],
            ].map(([l, v, green]) => (
              <div key={l as string} className="bg-slate-800/50 rounded-lg p-3 border border-slate-700/50">
                <p className="text-[10px] text-slate-500 uppercase tracking-wider mb-1">{l as string}</p>
                {v && v !== "—" ? (
                  <p className={`text-sm font-semibold ${green ? "text-emerald-400" : "text-slate-200"}`}>{v as string}</p>
                ) : (
                  <p className="text-sm text-slate-600">—</p>
                )}
              </div>
            ))}
          </div>

          {/* Attributes */}
          {attr1.length > 0 && (
            <div>
              <p className="text-[10px] text-slate-500 uppercase tracking-wider mb-2">{attr1Label} / Variants</p>
              <div className="flex flex-wrap gap-1.5">
                {attr1.map((f, i) => (
                  <span key={i} className="text-xs px-2 py-1 rounded-md bg-indigo-500/10 border border-indigo-500/20 text-indigo-300">{f}</span>
                ))}
              </div>
            </div>
          )}

          {/* Variant table with SKU + Expiry */}
          {product.variants && product.variants.length > 0 && (
            <div>
              <p className="text-[10px] text-slate-500 uppercase tracking-wider mb-2">Variant Breakdown</p>
              <div className="rounded-lg overflow-hidden border border-slate-800">
                <table className="w-full text-xs">
                  <thead className="bg-slate-800/70">
                    <tr>
                      <th className="px-3 py-2 text-slate-500 font-semibold uppercase tracking-wider text-left">{FIELD_META[attr1Key].label}</th>
                      <th className="px-3 py-2 text-slate-500 font-semibold uppercase tracking-wider text-left">{FIELD_META[attr2Key].label}</th>
                      <th className="px-3 py-2 text-slate-500 font-semibold uppercase tracking-wider text-left">SKU</th>
                      <th className="px-3 py-2 text-slate-500 font-semibold uppercase tracking-wider text-left">Exp. Date</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {product.variants.map((v, i) => {
                      const expiring = isExpiringSoon(v.expirationDate);
                      return (
                        <tr key={i} className="hover:bg-slate-800/30 transition-colors">
                          <td className="px-3 py-2 text-slate-300">{v[attr1Key] || v.flavor || v.value || <span className="text-slate-600">—</span>}</td>
                          <td className="px-3 py-2 text-slate-400 font-mono">{v[attr2Key] || v.size || <span className="text-slate-600">—</span>}</td>
                          <td className="px-3 py-2 text-slate-500 font-mono">{v.sku || <span className="text-slate-600">—</span>}</td>
                          <td className="px-3 py-2">
                            {v.expirationDate ? (
                              <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold ${expiring
                                ? "bg-amber-500/15 text-amber-400 border border-amber-500/30"
                                : "bg-slate-700/60 text-slate-400 border border-slate-600/50"
                                }`}>
                                {expiring && <AlertTriangle className="w-2.5 h-2.5" />}
                                {v.expirationDate}
                              </span>
                            ) : <span className="text-slate-600">—</span>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Stores */}
          {product.stores && product.stores.length > 0 && (
            <div>
              <p className="text-[10px] text-slate-500 uppercase tracking-wider mb-2">Sold at ({product.stores.length})</p>
              <div className="rounded-lg overflow-x-auto border border-slate-800">
                <table className="w-full text-xs">
                  <thead className="bg-slate-800/70">
                    <tr>{["Store", "Branch", "Location", "Type", "Stock"].map(h => (
                      <th key={h} className={`px-3 py-2 text-slate-500 font-semibold uppercase tracking-wider ${h === "Stock" ? "text-right" : "text-left"}`}>{h}</th>
                    ))}</tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {product.stores.map((s, i) => (
                      <tr key={i} className="hover:bg-slate-800/30 transition-colors">
                        <td className="px-3 py-2 text-slate-200">{s.store}</td>
                        <td className="px-3 py-2 text-slate-400">{s.branch || <span className="text-slate-600">—</span>}</td>
                        <td className="px-3 py-2 text-slate-400">{s.location || <span className="text-slate-600">—</span>}</td>
                        <td className="px-3 py-2 text-slate-400">{STORE_TYPES.find(t => t.value === s.storeType)?.label || <span className="text-slate-600">—</span>}</td>
                        <td className="px-3 py-2 text-right font-mono text-slate-300">{s.stock ?? <span className="text-slate-600">—</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Edit Product Modal ───────────────────────────────────────────────────────
function EditModal({
  product,
  onClose,
  onSaved,
}: {
  product: Product;
  onClose: () => void;
  onSaved: (updated: Product) => void;
}) {
  const seedVariants = (): ProductVariant[] => {
    // Older variants may hold their values under segment names; show them in flavor/size.
    if (product.variants?.length) return product.variants.map(v => ({ ...v,
      flavor: v.flavor || v.specs || v.dosage || v.value || "", size: v.size || v.dimensions || v.form || "" }));
    if (product.flavor || product.size || product.dosage || product.form || product.specs || product.dimensions) {
      return [{
        flavor: product.flavor || product.specs || product.dosage || "",
        size: product.size || product.dimensions || product.form || "",
        dosage: product.dosage || "",
        form: product.form || "",
        specs: product.specs || "",
        dimensions: product.dimensions || "",
      }];
    }
    return [{ flavor: "", size: "" }];
  };

  const [name, setName] = useState(getProductName(product));
  const [imageUrl, setImageUrl] = useState(product.image_url ?? product.image ?? "");
  const [imageFile, setImageFile] = useState<File | null>(null);
  const imageUpload = useRef<MediaUpload | null>(null);
  const savingRef = useRef(false);
  const [brand, setBrand] = useState(getBrand(product));
  const [category, setCategory] = useState(product.category || "");
  const [segment, setSegment] = useState(product.segment || "");
  const [status, setStatus] = useState(getStatus(product));
  const [variants, setVariants] = useState<ProductVariant[]>(seedVariants);
  const [storeRows, setStoreRows] = useState<StoreRow[]>(() => toStoreRows(product.stores));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const segFields = getSegmentFields(segment);

  const handleSegmentChange = (next: string) => {
    setSegment(next);
    setError("");
  };

  const uniqueSegments = ["Grocery", "Pharmacy", "Hardware"];

  const updateVariant = (i: number, field: keyof ProductVariant, val: string) => {
    setVariants(prev => prev.map((v, idx) =>
      idx === i ? { ...v, [field]: val } : v
    ));
  };

  const addVariant = () => {
    const f = getSegmentFields(segment);
    setVariants(prev => [...prev, { [f.field1.key]: "", [f.field2.key]: "" }]);
  };
  const removeVariant = (i: number) => setVariants(prev => prev.filter((_, idx) => idx !== i));
  const variantUploads = useRef(new Map<File, MediaUpload>());
  const pickPhoto = (i: number, file: File) => { setError(''); setVariants(prev => pickVariantPhoto(prev, i, file, v => v[segFields.field1.key] || '')); };
  const removePhoto = (i: number) => setVariants(prev => clearVariantPhoto(prev, i));

  const handleSave = async () => {
    if (savingRef.current) return;
    if (!name.trim()) { setError("Product name is required."); return; }
    const storeCheck = storesPayload(storeRows);
    if (storeCheck.error) { setError(storeCheck.error); return; }
    savingRef.current = true;
    setSaving(true); setError("");
    try {
      const user = auth.currentUser;
      if (!user) throw new Error('Sign in as Admin to save.');
      const cleaned = await withUploadedVariantPhotos(user, variants, variantUploads.current);
      let imageFields: { image_url?: string; image_asset_id?: string } = {};
      if (imageFile) {
        imageUpload.current ??= { uid: user.uid, key: crypto.randomUUID(), file: imageFile };
        imageFields = { image_url: '', image_asset_id: await uploadProductImage(user, 'catalog', imageUpload.current) };
      } else if (imageUrl !== (product.image_url ?? product.image ?? '')) {
        imageFields = { image_url: normalizeProductImageUrl(imageUrl), image_asset_id: '' };
      }
      const payload = {
        name: name.trim(), brand: brand.trim(), category: category.trim(), segment, status,
        ...imageFields, variants: cleaned, stores: storeCheck.stores,
      };
      const result = await catalogRequest<{ product: Product; possibleDuplicates: string[] }>(
        '/' + encodeURIComponent(product.id), 'PATCH',
        { product: payload, expectedRevision: product.catalogRevision ?? 0 });
      onSaved(result.product);
      if (result.possibleDuplicates.length) void appAlert({ title: 'Saved — possible duplicates', tone: 'warning',
        message: 'Other products have the same brand and name: ' + result.possibleDuplicates.join(', ') + '. Check whether they should be merged.' });
      onClose();
    } catch (e: any) {
      setError(e.message || "Failed to save. Try again.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const showExpiry = categoryNeedsExpiry(category);
  const inputCls = "w-full bg-slate-800/70 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-indigo-500/70 focus:ring-1 focus:ring-indigo-500/20 transition-colors";
  const labelCls = "block text-[10px] font-semibold text-slate-500 uppercase tracking-wider mb-1.5";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/90 backdrop-blur-md">
      <div className="w-full max-w-3xl max-h-[90vh] flex flex-col rounded-2xl border border-slate-700/80 bg-slate-900 shadow-2xl shadow-black/60 overflow-hidden">

        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-indigo-500/15 border border-indigo-500/25 flex items-center justify-center">
              <Pencil className="w-4 h-4 text-indigo-400" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white leading-snug">Edit Product</h2>
              <p className="text-[11px] text-slate-500 truncate max-w-xs">{getProductName(product)}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-500 hover:text-slate-300 transition-colors">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">

          {/* Base fields */}
          <div className="grid grid-cols-2 gap-4">
            <div className="col-span-2">
              <label className={labelCls}>Product Name *</label>
              <input value={name} onChange={e => setName(e.target.value)} placeholder="Product name" className={inputCls} />
            </div>
            <div className="col-span-2">
              <ProductImageField imageUrl={imageUrl} onImageUrlChange={setImageUrl} file={imageFile}
                onFileChange={file => { imageUpload.current = null; setImageFile(file); }} disabled={saving} />
            </div>
            <div>
              <label className={labelCls}>Brand</label>
              <input value={brand} onChange={e => setBrand(e.target.value)} placeholder="Brand" className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Segment *</label>
              <select value={segment} onChange={e => handleSegmentChange(e.target.value)} className={inputCls}>
                <option value="">— Select Segment —</option>
                {uniqueSegments.map(seg => <option key={seg} value={seg}>{seg}</option>)}
              </select>
            </div>
            <div>
              <label className={labelCls}>Category *</label>
              <input value={category} onChange={e => setCategory(e.target.value)} placeholder="e.g. Canned Goods" className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Status</label>
              <select value={status} onChange={e => setStatus(e.target.value)} className={inputCls}>
                <option value="Active">Active</option>
                <option value="Archived">Archived</option>
              </select>
            </div>
          </div>

          {/* Variants */}
          <div>
            <div className="flex items-center justify-between mb-3">
              <p className={labelCls + " mb-0"}>Variants</p>
              <button onClick={addVariant}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium text-indigo-400 border border-indigo-500/30 hover:bg-indigo-500/10 transition-colors">
                <Plus className="w-3 h-3" /> Add Variant
              </button>
            </div>

            <div className="rounded-xl border border-slate-800 overflow-hidden">
              <div className={`grid bg-slate-800/60 px-3 py-2 gap-2 ${showExpiry ? "grid-cols-[36px_1fr_90px_100px_110px_32px]" : "grid-cols-[36px_1fr_90px_100px_32px]"}`}>
                {["Photo", segFields.field1.label, segFields.field2.label, "SKU", ...(showExpiry ? ["Exp. Date"] : []), ""].map(h => (
                  <p key={h} className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">{h}</p>
                ))}
              </div>

              <div className="divide-y divide-slate-800/60">
                {variants.length === 0 && (
                  <p className="text-xs text-slate-600 text-center py-4">No variants. Click "Add Variant" to begin.</p>
                )}
                {variants.map((v, i) => (
                  <div key={i} className={`grid px-3 py-2 gap-2 items-center hover:bg-slate-800/20 ${showExpiry ? "grid-cols-[36px_1fr_90px_100px_110px_32px]" : "grid-cols-[36px_1fr_90px_100px_32px]"}`}>
                    <VariantPhotoCell variant={v} disabled={saving}
                      label={[v[segFields.field1.key], v[segFields.field2.key]].filter(Boolean).join(' ') || `variant ${i + 1}`}
                      onPick={file => pickPhoto(i, file)} onRemove={() => removePhoto(i)} onError={setError} />
                    <input value={v[segFields.field1.key] || ""} onChange={e => updateVariant(i, segFields.field1.key, e.target.value)}
                      placeholder={segFields.field1.placeholder} className={inputCls + " py-1.5 text-xs"} />
                    <input value={v[segFields.field2.key] || ""} onChange={e => updateVariant(i, segFields.field2.key, e.target.value)}
                      placeholder={segFields.field2.placeholder} className={inputCls + " py-1.5 text-xs"} />
                    <input value={v.sku || ""} onChange={e => updateVariant(i, "sku", e.target.value)}
                      placeholder="e.g. ABC-001" className={inputCls + " py-1.5 text-xs"} />
                    {showExpiry && (
                      <input type="date" value={v.expirationDate || ""}
                        onChange={e => updateVariant(i, "expirationDate", e.target.value)}
                        className={inputCls + " py-1.5 text-xs"} />
                    )}
                    <button onClick={() => removeVariant(i)}
                      className="w-8 h-8 flex items-center justify-center rounded-md text-slate-600 hover:text-red-400 hover:bg-red-500/10 transition-colors">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
            <p className="text-[10px] text-slate-500 mt-1.5 ml-0.5">Photo: give each {segFields.field1.label.toLowerCase()} its own picture. Customers see it when they pick that variant. Choosing a photo also sets it on the other sizes of the same {segFields.field1.label.toLowerCase()} that have no photo yet (or shared the old one).</p>
            {showExpiry && (
              <p className="text-[10px] text-slate-600 mt-1.5 ml-0.5">* Expiration Date applies to perishable/medicine categories only.</p>
            )}
          </div>

          <StoresEditor rows={storeRows} onChange={setStoreRows} disabled={saving} />

          {error && (
            <div className="rounded-lg bg-red-500/10 border border-red-500/25 px-4 py-2.5 text-xs text-red-400">
              {error}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 px-6 py-4 border-t border-slate-800 bg-slate-900/80 shrink-0">
          <button onClick={onClose} disabled={saving}
            className="px-4 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800 border border-slate-700/50 transition-colors">
            Cancel
          </button>
          <button onClick={handleSave} disabled={saving}
            className="inline-flex items-center gap-2 px-5 py-2 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white border border-indigo-500/50 transition-colors disabled:opacity-60 disabled:cursor-not-allowed">
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            {saving ? "Saving…" : "Save Changes"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Add Product Modal ───────────────────────────────────────────────────────
function AddProductModal({
  onClose,
  onAdded,
  existingProducts,
}: {
  onClose: () => void;
  onAdded: (result: { product: Product; isUpdate: boolean }) => void;
  existingProducts: Product[];
}) {
  const [name, setName] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [imageFile, setImageFile] = useState<File | null>(null);
  const createAttempt = useRef<{ uid: string; key: string; product: Record<string, unknown>; media?: MediaUpload; variantsUploaded?: boolean } | null>(null);
  const creating = useRef(false);
  const [pendingCreate, setPendingCreate] = useState(false);
  const [brand, setBrand] = useState("");
  const [category, setCategory] = useState("");
  const [segment, setSegment] = useState("");
  const [variants, setVariants] = useState<ProductVariant[]>([{ flavor: "", size: "" }]);
  const [storeRows, setStoreRows] = useState<StoreRow[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const uniqueSegments = ["Grocery", "Pharmacy", "Hardware"];

  const segFields = getSegmentFields(segment);

  const handleSegmentChange = (next: string) => {
    setSegment(next);
    setError("");
  };

  const updateVariant = (i: number, field: keyof ProductVariant, val: string) => {
    setVariants(prev => prev.map((v, idx) =>
      idx === i ? { ...v, [field]: val } : v
    ));
  };

  const addVariant = () => {
    const f = getSegmentFields(segment);
    setVariants(prev => [...prev, { [f.field1.key]: "", [f.field2.key]: "" }]);
  };
  const removeVariant = (i: number) => setVariants(prev => prev.filter((_, idx) => idx !== i));
  const variantUploads = useRef(new Map<File, MediaUpload>());
  const pickPhoto = (i: number, file: File) => { setError(''); setVariants(prev => pickVariantPhoto(prev, i, file, v => v[segFields.field1.key] || '')); };
  const removePhoto = (i: number) => setVariants(prev => clearVariantPhoto(prev, i));

  const handleAdd = async () => {
    if (creating.current) return;
    if (!name.trim()) { setError("Product name is required."); return; }
    const storeCheck = storesPayload(storeRows);
    if (storeCheck.error) { setError(storeCheck.error); return; }
    creating.current = true;
    setSaving(true); setError("");
    try {
      const user = auth.currentUser;
      if (!user) throw new Error('Sign in as Admin to create a product.');
      if (createAttempt.current && createAttempt.current.uid !== user.uid) throw new Error('Sign back into the creating account to retry.');
      if (!createAttempt.current) {
        const image_url = normalizeProductImageUrl(imageUrl);
        const cleaned = variants.map(({ _file, ...rest }) => rest);
        const key = crypto.randomUUID();
        createAttempt.current = { uid: user.uid, key,
          product: { name: name.trim(), brand: brand.trim(), category: category.trim(), segment, variants: cleaned, image_url,
            ...(storeCheck.stores.length ? { stores: storeCheck.stores } : {}) },
          ...(imageFile ? { media: { uid: user.uid, key, file: imageFile } } : {}) };
      }
      setPendingCreate(true);
      // Variant photos picked in this form are uploaded once, then kept with the attempt.
      if (variants.some(v => v._file) && !createAttempt.current.variantsUploaded) {
        createAttempt.current.product.variants = await withUploadedVariantPhotos(user, variants, variantUploads.current);
        createAttempt.current.variantsUploaded = true;
      }
      if (createAttempt.current.media && !createAttempt.current.media.assetId) {
        createAttempt.current.product.image_asset_id = await uploadProductImage(user, 'catalog', createAttempt.current.media);
      }
      const result = await catalogRequest<{ product: Product; possibleDuplicates: string[] }>('', 'POST', {
        product: createAttempt.current.product,
      }, createAttempt.current.key);
      onAdded({ product: result.product, isUpdate: false });
      if (result.possibleDuplicates.length) void appAlert({ title: 'Created — possible duplicates', tone: 'warning',
        message: 'Other products have the same brand and name: ' + result.possibleDuplicates.join(', ') + '. Check whether they should be merged.' });
      onClose();
    } catch (e: any) {
      setError(e.message || "Failed to save. Try again.");
      if ([400, 413, 415].includes(e.status)) { createAttempt.current = null; setPendingCreate(false); }
    } finally {
      creating.current = false;
      setSaving(false);
    }
  };

  const showExpiry = categoryNeedsExpiry(category);
  const inputCls = "w-full bg-slate-800/70 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-indigo-500/70 focus:ring-1 focus:ring-indigo-500/20 transition-colors";
  const labelCls = "block text-[10px] font-semibold text-slate-500 uppercase tracking-wider mb-1.5";

  // Detect matching existing product for preview
  const warningKey = brandNameWarning(brand, name);
  const matchedProduct = warningKey ? existingProducts.find(p =>
    brandNameWarning(getBrand(p), getProductName(p)) === warningKey
  ) : undefined;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/90 backdrop-blur-md">
      <div className="w-full max-w-3xl max-h-[90vh] flex flex-col rounded-2xl border border-slate-700/80 bg-slate-900 shadow-2xl shadow-black/60 overflow-hidden">

        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/25 flex items-center justify-center">
              <Plus className="w-4 h-4 text-emerald-400" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white">Add New Product</h2>
              <p className="text-[11px] text-slate-500">Canonical duplicates are blocked; distinct variants are never merged automatically.</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-500 hover:text-slate-300 transition-colors">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <fieldset disabled={saving || pendingCreate} className="flex-1 min-w-0 overflow-y-auto p-6 space-y-5">

          {/* Duplicate warning */}
          {matchedProduct && (
            <div className="rounded-lg bg-amber-500/10 border border-amber-500/30 px-4 py-3 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-400 mt-0.5 shrink-0" />
              <div>
                <p className="text-xs font-semibold text-amber-300">Possible Brand + Product Name duplicate</p>
                <p className="text-[11px] text-amber-400/80 mt-0.5">
                  Review the variant details of {getProductName(matchedProduct)}. Saving creates a separate product only if canonical identity is different.
                </p>
              </div>
            </div>
          )}

          {/* Base fields */}
          <div className="grid grid-cols-2 gap-4">
            <div className="col-span-2">
              <label className={labelCls}>Product Name *</label>
              <input value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Piattos Cheese" className={inputCls} />
            </div>
            <div className="col-span-2">
              <ProductImageField imageUrl={imageUrl} onImageUrlChange={setImageUrl} file={imageFile} onFileChange={setImageFile}
                disabled={saving || pendingCreate} />

            </div>
            <div>
              <label className={labelCls}>Brand</label>
              <input value={brand} onChange={e => setBrand(e.target.value)} placeholder="e.g. Jack 'n Jill" className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Segment *</label>
              <select value={segment} onChange={e => handleSegmentChange(e.target.value)} className={inputCls}>
                <option value="">— Select Segment —</option>
                {uniqueSegments.map(seg => <option key={seg} value={seg}>{seg}</option>)}
              </select>
            </div>
            <div className="col-span-2">
              <label className={labelCls}>Category *</label>
              <input value={category} onChange={e => setCategory(e.target.value)} placeholder="e.g. Snacks" className={inputCls} />
            </div>
          </div>

          {/* Variants */}
          <div>
            <div className="flex items-center justify-between mb-3">
              <p className={labelCls + " mb-0"}>Variants</p>
              <button onClick={addVariant}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium text-indigo-400 border border-indigo-500/30 hover:bg-indigo-500/10 transition-colors">
                <Plus className="w-3 h-3" /> Add Variant
              </button>
            </div>

            <div className="rounded-xl border border-slate-800 overflow-hidden">
              <div className={`grid bg-slate-800/60 px-3 py-2 gap-2 ${showExpiry ? "grid-cols-[36px_1fr_90px_100px_110px_32px]" : "grid-cols-[36px_1fr_90px_100px_32px]"}`}>
                {["Photo", segFields.field1.label, segFields.field2.label, "SKU", ...(showExpiry ? ["Exp. Date"] : []), ""].map(h => (
                  <p key={h} className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">{h}</p>
                ))}
              </div>
              <div className="divide-y divide-slate-800/60">
                {variants.length === 0 && (
                  <p className="text-xs text-slate-600 text-center py-4">No variants. Click "Add Variant" to begin.</p>
                )}
                {variants.map((v, i) => (
                  <div key={i} className={`grid px-3 py-2 gap-2 items-center hover:bg-slate-800/20 ${showExpiry ? "grid-cols-[36px_1fr_90px_100px_110px_32px]" : "grid-cols-[36px_1fr_90px_100px_32px]"}`}>
                    <VariantPhotoCell variant={v} disabled={saving}
                      label={[v[segFields.field1.key], v[segFields.field2.key]].filter(Boolean).join(' ') || `variant ${i + 1}`}
                      onPick={file => pickPhoto(i, file)} onRemove={() => removePhoto(i)} onError={setError} />
                    <input value={v[segFields.field1.key] || ""} onChange={e => updateVariant(i, segFields.field1.key, e.target.value)}
                      placeholder={segFields.field1.placeholder} className={inputCls + " py-1.5 text-xs"} />
                    <input value={v[segFields.field2.key] || ""} onChange={e => updateVariant(i, segFields.field2.key, e.target.value)}
                      placeholder={segFields.field2.placeholder} className={inputCls + " py-1.5 text-xs"} />
                    <input value={v.sku || ""} onChange={e => updateVariant(i, "sku", e.target.value)}
                      placeholder="e.g. ABC-001" className={inputCls + " py-1.5 text-xs"} />
                    {showExpiry && (
                      <input type="date" value={v.expirationDate || ""}
                        onChange={e => updateVariant(i, "expirationDate", e.target.value)}
                        className={inputCls + " py-1.5 text-xs"} />
                    )}
                    <button onClick={() => removeVariant(i)}
                      className="w-8 h-8 flex items-center justify-center rounded-md text-slate-600 hover:text-red-400 hover:bg-red-500/10 transition-colors">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
            <p className="text-[10px] text-slate-500 mt-1.5 ml-0.5">Photo: give each {segFields.field1.label.toLowerCase()} its own picture. Customers see it when they pick that variant. Choosing a photo also sets it on the other sizes of the same {segFields.field1.label.toLowerCase()} that have no photo yet (or shared the old one).</p>
            {showExpiry && (
              <p className="text-[10px] text-slate-600 mt-1.5 ml-0.5">* Expiration Date applies to perishable/medicine categories only.</p>
            )}
          </div>

          <StoresEditor rows={storeRows} onChange={setStoreRows} disabled={saving} />

          {error && (
            <div className="rounded-lg bg-red-500/10 border border-red-500/25 px-4 py-2.5 text-xs text-red-400">
              {error}
            </div>
          )}
        </fieldset>
        {/* Footer */}
        <div className="flex items-center justify-end gap-2 px-6 py-4 border-t border-slate-800 bg-slate-900/80 shrink-0">
          <button onClick={onClose} disabled={saving}
            className="px-4 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800 border border-slate-700/50 transition-colors">
            Cancel
          </button>
          <button onClick={handleAdd} disabled={saving}
            className="inline-flex items-center gap-2 px-5 py-2 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white border border-emerald-500/50 transition-colors disabled:opacity-60 disabled:cursor-not-allowed">
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            {saving ? "Saving…" : pendingCreate ? "Retry Same Product" : "Save Product"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Action Button (standardized) ─────────────────────────────────────────────
type ActionTone = "view" | "edit" | "archive" | "danger";

function TooltipButton({
  icon: Icon,
  label,
  tone = "view",
  onClick,
  alignEnd = false,
}: {
  icon: LucideIcon;
  label: string;
  tone?: ActionTone;
  onClick: () => void;
  /** Anchor the tooltip to the button's right edge so the last button's label never spills past the table. */
  alignEnd?: boolean;
}) {
  const tooltipId = useId();
  // Open upward unless the sticky table header (or the scroll box edge) would cover the label.
  const [below, setBelow] = useState(false);
  const place = (target: HTMLElement) => {
    const box = target.closest<HTMLElement>('[data-tooltip-bounds]');
    if (!box) return setBelow(false);
    const header = box.querySelector('thead')?.getBoundingClientRect().height ?? 0;
    setBelow(target.getBoundingClientRect().top - (box.getBoundingClientRect().top + header) < 40);
  };

  // Quiet grey icons; each action shows its colour on hover/focus.
  const variants = {
    view: "hover:bg-blue-500/10 hover:text-blue-300",
    edit: "hover:bg-emerald-500/10 hover:text-emerald-300",
    archive: "hover:bg-amber-500/10 hover:text-amber-300",
    danger: "hover:bg-red-500/10 hover:text-red-300",
  };

  const activeVariant = variants[tone];

  return (
    <span className="group/btn relative inline-flex" onMouseEnter={e => place(e.currentTarget)} onFocus={e => place(e.currentTarget)}>
      <button
        type="button"
        aria-label={label}
        aria-describedby={tooltipId}
        onClick={onClick}
        className={`inline-flex select-none items-center justify-center rounded-lg w-8 h-8 bg-transparent text-slate-400 outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-slate-400 ${activeVariant}`}
      >
        <Icon className="w-4 h-4" strokeWidth={2} />
      </button>

      {/* Tooltip */}
      <span
        id={tooltipId}
        role="tooltip"
        className={`pointer-events-none absolute z-50 ${below ? "top-full mt-2 -translate-y-1" : "bottom-full mb-2 translate-y-1"} ${alignEnd ? "right-0" : "left-1/2 -translate-x-1/2"} whitespace-nowrap rounded-md border border-slate-700 bg-slate-900/95 px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 opacity-0 shadow-xl shadow-black/50 transition-all duration-200 group-hover/btn:translate-y-0 group-focus-within/btn:translate-y-0 group-focus-within/btn:opacity-100 group-hover/btn:opacity-100`}
      >
        {label}
        {/* Tooltip Arrow */}
        <span className={`absolute ${below ? "-top-1 border-b-[4px] border-b-slate-700" : "-bottom-1 border-t-[4px] border-t-slate-700"} ${alignEnd ? "right-3" : "left-1/2 -translate-x-1/2"} border-l-[4px] border-r-[4px] border-l-transparent border-r-transparent`} />
      </span>
    </span>
  );
}

const PRODUCTS_PER_PAGE = 50;

// Page numbers to show: first, last, the current page and its neighbours; null marks a gap.
function pageList(current: number, count: number): (number | null)[] {
  const wanted = [...new Set([0, count - 1, current - 1, current, current + 1])].filter(p => p >= 0 && p < count).sort((a, b) => a - b);
  return wanted.flatMap((p, i) => i > 0 && p - wanted[i - 1] > 1 ? [null, p] : [p]);
}
// A photo link, or a photo uploaded through the site.
const hasImage = (p: Product) => !!productImageSource(p) || !!(p as { image_asset_id?: string }).image_asset_id;

// ─── Main Page ────────────────────────────────────────────────────────────────
export default function MasterProductCatalogPage() {
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("Active");
  const [segmentFilter, setSegmentFilter] = useState("All");
  // "missing": products without a photo, to export, fill image_url and import again.
  const [imageFilter, setImageFilter] = useState<"all" | "missing">("all");
  const [viewProduct, setViewProduct] = useState<Product | null>(null);
  const [editProduct, setEditProduct] = useState<Product | null>(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [showMergeModal, setShowMergeModal] = useState(false);
  // Products ticked for "Merge selected" (kept while paging and searching).
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [showManualMerge, setShowManualMerge] = useState(false);
  const togglePicked = (id: string) => setPicked(previous => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const [page, setPage] = useState(0);
  const [importNotice, setImportNotice] = useState("");
  const query = search;

  useEffect(() => { fetchProducts(); }, []);
  // Any new search or filter starts again from the first page.
  useEffect(() => { setPage(0); }, [query, statusFilter, segmentFilter, imageFilter]);

  const fetchProducts = async () => {
    setLoading(true);
    try {
      const snap = await getDocs(collection(db, "products"));
      const data: Product[] = snap.docs.map(d => ({ id: d.id, ...d.data() } as Product));
      data.sort((a, b) => (getProductName(a)).localeCompare(getProductName(b)));
      setProducts(data);
    } catch (e) { console.error(e); }
    finally { setLoading(false); }
  };

  const changeState = async (p: Product, action: 'archive' | 'restore' | 'delete') => {
    try {
      const result = await catalogRequest<{ product: Product | null }>(
        '/' + encodeURIComponent(p.id) + (action === 'delete' ? '' : '/' + action),
        action === 'delete' ? 'DELETE' : 'POST', { expectedRevision: p.catalogRevision ?? 0 });
      setProducts(previous => action === 'delete' ? previous.filter(item => item.id !== p.id)
        : previous.map(item => item.id === p.id && result.product ? result.product : item));
    } catch (cause) {
      void appAlert({ title: 'Change not saved', tone: 'danger',
        message: cause instanceof Error ? cause.message : 'Catalog change failed. Reload and retry.' });
    }
  };
  const handleArchive = (p: Product) => {
    void appConfirm({ title: 'Archive product?', tone: 'warning', confirmLabel: 'Archive',
      message: getProductName(p) + ' will be hidden from customers and the API. You can restore it later from the Archived tab.' })
      .then(ok => { if (ok) void changeState(p, 'archive'); });
  };
  const handleDelete = (p: Product) => {
    void appConfirm({ title: 'Delete product permanently?', tone: 'danger', confirmLabel: 'Delete',
      message: getProductName(p) + ' will be removed from the catalog. This cannot be undone.\nIts name and SKUs stay reserved, so it cannot be added again as a new product.' })
      .then(ok => { if (ok) void changeState(p, 'delete'); });
  };
  const handleRestore = (p: Product) => { void changeState(p, 'restore'); };

  const handleSaved = (updated: Product) => {
    setProducts(prev => prev.map(x => x.id === updated.id ? updated : x));
  };

  const handleAdded = ({ product, isUpdate }: { product: Product; isUpdate: boolean }) => {
    if (isUpdate) {
      setProducts(prev => prev.map(p => p.id === product.id ? product : p));
    } else {
      setProducts(prev => [product, ...prev].sort((a, b) => getProductName(a).localeCompare(getProductName(b))));
    }
  };

  const filtered = useMemo(() => products.filter(p => {
    const q = query.toLowerCase();
    const matchSearch = !query ||
      getProductName(p).toLowerCase().includes(q) ||
      getBrand(p).toLowerCase().includes(q) ||
      (p.sku || "").toLowerCase().includes(q) ||
      (p.category || "").toLowerCase().includes(q);
    const matchStatus = statusFilter === "All" || getStatus(p) === statusFilter;
    const matchSeg = segmentFilter === "All" || p.segment === segmentFilter;
    const matchImage = imageFilter === "all" || !hasImage(p);
    return matchSearch && matchStatus && matchSeg && matchImage;
  }), [products, query, statusFilter, segmentFilter, imageFilter]);
  const missingImages = useMemo(() => products.filter(p => !hasImage(p)).length, [products]);

  // Only one page of rows is drawn; drawing thousands at once made the page lag.
  const pageCount = Math.max(1, Math.ceil(filtered.length / PRODUCTS_PER_PAGE));
  const currentPage = Math.min(page, pageCount - 1);
  const pageStart = currentPage * PRODUCTS_PER_PAGE;
  const pageItems = filtered.slice(pageStart, pageStart + PRODUCTS_PER_PAGE);
  const tableTop = useRef<HTMLDivElement>(null);
  const goToPage = (next: number) => { setPage(next); tableTop.current?.scrollTo({ top: 0 }); };

  const total = products.length;
  const active = products.filter(p => getStatus(p) === "Active").length;
  const archived = products.filter(p => getStatus(p) === "Archived").length;
  const grocery = products.filter(p => getStatus(p) === "Active" && p.segment === "Grocery").length;
  const hardware = products.filter(p => getStatus(p) === "Active" && p.segment === "Hardware").length;
  const pharmacy = products.filter(p => getStatus(p) === "Active" && p.segment === "Pharmacy").length;
  const pct = (n: number) => total ? `${Math.round(n / total * 100)}% of total` : "0%";


  return (
    <div className="w-full px-6 max-sm:px-0 lg:px-8 space-y-5 pb-8">

      {/* ── Page Header ── */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="text-xl font-bold text-white flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-slate-800 border border-slate-700 flex items-center justify-center shrink-0">
              <Package className="w-4 h-4 text-slate-300" />
            </div>
            Master Product Catalog
          </h1>
          <p className="text-xs text-slate-500 mt-1 sm:ml-[42px]">Manage all products, variations, and approvals across all segments.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 lg:shrink-0">
          {/* Add Product */}
          <button onClick={() => setShowAddModal(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white [--color-white:#fff] border border-blue-500/50 transition-colors">
            <Plus className="w-3.5 h-3.5" /> Add Product
          </button>
          <button onClick={() => {
              // Ask first: the button is easy to hit by accident and the download starts at once.
              const count = filtered.length;
              if (!count) return;
              const missing = imageFilter === "missing";
              void appConfirm({ title: "Export CSV?", confirmLabel: "Download",
                message: `This downloads ${count.toLocaleString()} product${count === 1 ? "" : "s"}${missing ? " without a photo" : ""} as ${missing ? "products_missing_images.csv" : "master_catalog.csv"}.` })
                .then(ok => { if (ok) exportCSV(filtered, missing ? "products_missing_images.csv" : "master_catalog.csv"); });
            }}
            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 border border-slate-700 flex items-center gap-1.5 transition-colors">
            <Download className="w-3.5 h-3.5" /> Export CSV
          </button>
          {picked.size > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <button onClick={() => setShowManualMerge(true)} disabled={picked.size < 2}
                title={picked.size < 2 ? "Tick at least two products" : "Merge the ticked products into one product"}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 border border-slate-700 flex items-center gap-1.5 transition-colors disabled:opacity-50">
                <Layers className="w-3.5 h-3.5" /> Merge selected ({picked.size})
              </button>
              <button onClick={() => setPicked(new Set())} className="px-2 py-1.5 rounded-lg text-xs text-slate-400 hover:text-white">Clear</button>
            </span>
          )}
          <button onClick={() => setShowMergeModal(true)}
            title="Combine products that are only different sizes of one product"
            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 border border-slate-700 flex items-center gap-1.5 transition-colors">
            <Layers className="w-3.5 h-3.5" /> Merge duplicates
          </button>
          <button onClick={() => setShowImportModal(true)}
            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 border border-slate-700 flex items-center gap-1.5 transition-colors">
            <Upload className="w-3.5 h-3.5" /> Import CSV
          </button>
        </div>
      </div>

      {importNotice && (
        <div role="status" className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-sm text-emerald-100">
          <span>{importNotice}</span>
          <button onClick={() => setImportNotice("")} aria-label="Dismiss" className="text-emerald-300 hover:text-white"><X className="w-4 h-4" /></button>
        </div>
      )}

      {/* ── Stats Row ── */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
        {[
          { icon: <Package className="w-4 h-4 text-indigo-400" />, bg: "border border-slate-700", label: "Total Products", value: total.toLocaleString(), sub: `${active} active · ${archived} archived`, color: "text-white" },
          { icon: <ShoppingCart className="w-4 h-4 text-blue-400" />, bg: "border border-slate-700", label: "Grocery", value: grocery.toLocaleString(), sub: pct(grocery), color: "text-white" },
          { icon: <Wrench className="w-4 h-4 text-orange-400" />, bg: "border border-slate-700", label: "Hardware", value: hardware.toLocaleString(), sub: pct(hardware), color: "text-white" },
          { icon: <Pill className="w-4 h-4 text-emerald-400" />, bg: "border border-slate-700", label: "Pharmacy", value: pharmacy.toLocaleString(), sub: pct(pharmacy), color: "text-white" },
          { icon: <FolderArchive className="w-4 h-4 text-amber-400" />, bg: "border border-slate-700", label: "Archived", value: archived.toLocaleString(), sub: pct(archived), color: "text-white" },
        ].map(c => (
          <div key={c.label} className="flex items-center gap-3 rounded-xl p-3.5 border border-white/5 bg-slate-800/40">
            <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${c.bg}`}>{c.icon}</div>
            <div className="min-w-0">
              <p className="text-[10px] text-slate-500 mb-0.5 truncate">{c.label}</p>
              <p className={`text-xl font-bold leading-none ${c.color}`}>{c.value}</p>
              <p className="text-[10px] text-slate-600 mt-0.5 truncate">{c.sub}</p>
            </div>
          </div>
        ))}
      </div>

      {/* ── Table Card ── */}
      <div className="rounded-xl border border-slate-800/80 bg-[#111827] shadow-xl shadow-black/20 overflow-hidden">

        {/* Toolbar */}
        <div className="px-4 py-2.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-[#111827]">
          {/* Search (Moved to left) */}
          <div className="relative w-full sm:w-80">
            <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input type="text" placeholder="Search by name, brand, SKU…" value={search}
              onChange={e => setSearch(e.target.value)}
              className="h-9 w-full bg-slate-950/60 border border-slate-800 rounded-lg pl-9 pr-8 text-[13px] text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500/40 focus:ring-1 focus:ring-indigo-500/15" />
            {search && (
              <button onClick={() => setSearch("")} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-600 hover:text-slate-400">
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Segment selector */}
            <div className="relative">
              <select value={segmentFilter} onChange={e => setSegmentFilter(e.target.value)}
                aria-label="Segment"
                className="h-9 appearance-none pl-3 pr-8 rounded-lg text-xs font-medium bg-slate-950/60 border border-slate-800 text-slate-200 focus:outline-none focus:border-indigo-500/60 cursor-pointer">
                <option value="All">All Segments</option>
                <option value="Hardware">Hardware</option>
                <option value="Grocery">Grocery</option>
                <option value="Pharmacy">Pharmacy</option>
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-slate-500 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>
            {/* Products without a photo */}
            <button onClick={() => setImageFilter(imageFilter === "missing" ? "all" : "missing")}
              title="Show products without a photo. Export them, add image_url links, then Import CSV to fill them in."
              aria-pressed={imageFilter === "missing"}
              className={`inline-flex h-9 items-center gap-1.5 px-3 rounded-lg text-xs font-medium border transition-colors ${imageFilter === "missing"
                ? "bg-amber-500/15 text-amber-200 border-amber-500/40"
                : "text-slate-300 border-slate-800 hover:border-slate-700 hover:bg-slate-800/50"}`}>
              <ImageOff className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
              No image
              <span className="rounded-full bg-amber-500/15 px-1.5 text-[11px] font-semibold text-amber-300">{missingImages.toLocaleString()}</span>
            </button>
            {/* Status pills */}
            <div role="group" aria-label="Status" className="inline-flex h-9 items-center rounded-lg border border-slate-800 bg-slate-950/60 p-0.5">
              {["All", "Active", "Archived"].map(s => (
                <button key={s} onClick={() => setStatusFilter(s)} aria-pressed={statusFilter === s}
                  className={`h-full px-3 rounded-md text-xs font-medium transition-colors ${statusFilter === s
                    ? "bg-slate-700 text-white shadow-sm"
                    : "text-slate-400 hover:text-slate-200"
                    }`}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Table */}
        {/* Fills the screen below the top bar, toolbar and footer, so the list isn't cut short. */}
        <div ref={tableTop} data-tooltip-bounds className="overflow-auto max-h-[calc(100dvh-13rem)] min-h-[320px] custom-scrollbar">
          <table className="w-full text-left table-fixed border-separate border-spacing-0" style={{ minWidth: "940px" }}>
            {/* One width per column (5); Product takes the remaining space. */}
            <colgroup>
              <col style={{ width: "72px" }} />
              <col />
              <col style={{ width: "120px" }} />
              <col style={{ width: "34%" }} />
              <col style={{ width: "172px" }} />
            </colgroup>
            <thead>
              <tr>
                <th className="sticky top-0 z-20 bg-slate-900 border-b border-slate-800 px-4 py-2.5 text-[11px] font-semibold text-slate-400 uppercase tracking-wider whitespace-nowrap select-none pl-6 text-left">#</th>
                <th className="sticky top-0 z-20 bg-slate-900 border-b border-slate-800 px-4 py-2.5 text-[11px] font-semibold text-slate-400 uppercase tracking-wider whitespace-nowrap select-none text-left">Product</th>
                <th className="sticky top-0 z-20 bg-slate-900 border-b border-slate-800 px-4 py-2.5 text-[11px] font-semibold text-slate-400 uppercase tracking-wider whitespace-nowrap select-none text-left">Segment</th>
                <th className="sticky top-0 z-20 bg-slate-900 border-b border-slate-800 px-4 py-2.5 text-[11px] font-semibold text-slate-400 uppercase tracking-wider whitespace-nowrap select-none text-left">Variants</th>
                <th className="sticky top-0 z-30 bg-slate-900 border-b border-slate-800 px-4 py-2.5 text-[11px] font-semibold text-slate-400 uppercase tracking-wider whitespace-nowrap select-none sm:right-0 border-l pl-4 pr-6 text-center">Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={5} className="py-16 text-center text-slate-500">
                    <div className="w-6 h-6 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin mx-auto mb-2.5" />
                    <p className="text-xs">Loading catalog…</p>
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-16 text-center text-slate-500">
                    <Package className="w-10 h-10 text-slate-700 mx-auto mb-2.5" />
                    <p className="text-sm font-medium text-slate-400">No products match your criteria</p>
                    <p className="text-xs mt-1">Adjust filters or clear the search</p>
                  </td>
                </tr>
              ) : (
                pageItems.map((product, index) => {
                  const globalIndex = pageStart + index + 1;
                  const attrs1 = getAttr1(product);
                  const attrs2 = getAttr2(product);
                  const status = getStatus(product);
                  const isArchived = status === "Archived";
                  const expiryWarn = hasExpiryWarning(product);
                  const variantCount = product.variants?.length
                    ?? ((attrs1.length || attrs2.length) ? 1 : 0);
                  const [attr1Key, attr2Key] = getSegmentPair(product.segment);
                  const attr1Label = FIELD_META[attr1Key].label, attr2Label = FIELD_META[attr2Key].label;

                  return (
                    <tr key={product.id}
                      className="group transition-colors duration-150 hover:bg-slate-800/40">

                      {/* Number Column */}
                      <td className={`pl-6 pr-2 py-3 align-middle text-xs tabular-nums text-slate-500 border-b border-slate-800/60 ${isArchived ? "opacity-50" : ""} ${expiryWarn ? "border-l-2 border-l-amber-500/60" : ""}`}>
                        <label className="flex items-center gap-2.5 cursor-pointer">
                          <input type="checkbox" checked={picked.has(product.id)} onChange={() => togglePicked(product.id)}
                            aria-label={`Select ${getProductName(product)} to merge`} className="h-3.5 w-3.5 accent-indigo-500" />
                          {globalIndex}
                        </label>
                      </td>

                      {/* Product Column */}
                      <td className={`px-4 py-3 overflow-hidden align-middle border-b border-slate-800/60 ${isArchived ? "opacity-50" : ""}`}>
                        <div className="flex items-center gap-3">
                          {/* Thumbnail */}
                          <div key={productImageSource(product)} className="relative w-10 h-10 shrink-0">
                            {productImageSource(product) ? (
                              <img src={productImageSource(product)} alt={getProductName(product)} loading="lazy"
                                referrerPolicy="no-referrer" onError={showProductImageFallback}
                                className="w-10 h-10 rounded-lg object-cover border border-white/5 bg-slate-800/80" />
                            ) : null}
                            <div className={`absolute inset-0 w-10 h-10 rounded-lg bg-slate-800/80 border border-dashed border-slate-700 flex items-center justify-center ${productImageSource(product) ? 'hidden' : ''}`}>
                              <Package className="w-4 h-4 text-slate-500" />
                            </div>
                          </div>
                          {/* Info */}
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 min-w-0">
                              {expiryWarn && (
                                <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-amber-500/15 border border-amber-500/30 px-1 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-400">
                                  <AlertTriangle className="w-2.5 h-2.5" /> Expiring
                                </span>
                              )}
                              <p className="truncate text-sm font-semibold text-slate-100 leading-5" title={getProductName(product)}>{getProductName(product)}</p>
                            </div>
                            <p className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs leading-5 text-slate-400">
                              <span className="truncate font-medium" title={getBrand(product)}>{getBrand(product) || "No brand"}</span>
                              {product.category && <><span aria-hidden="true" className="text-slate-600">·</span><span className="truncate text-slate-500" title={product.category}>{product.category}</span></>}
                              {variantCount > 0 && <><span aria-hidden="true" className="text-slate-600">·</span><span className="inline-flex shrink-0 items-center gap-1 text-slate-500"><Layers className="w-3 h-3" aria-hidden="true" />{variantCount} {variantCount > 1 ? "variants" : "variant"}</span></>}
                            </p>
                          </div>
                        </div>
                      </td>

                      {/* Segment */}
                      <td className={`px-4 py-3 align-middle border-b border-slate-800/60 ${isArchived ? "opacity-50" : ""}`}>
                        {product.segment
                          ? <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${segmentStyle(product.segment)}`}>{product.segment}</span>
                          : <span className="text-[13px] text-slate-600">—</span>}
                      </td>

                      {/* Variants: the segment's two fields, each on its own labelled row */}
                      <td className={`px-4 py-3 overflow-hidden align-middle border-b border-slate-800/60 ${isArchived ? "opacity-50" : ""}`}>
                        {attrs1.length || attrs2.length ? (
                          <div className="space-y-1.5">
                            {[[attr1Label, attrs1, false], [attr2Label, attrs2, true]].map(([label, items, mono]) => (items as string[]).length > 0 && (
                              <div key={label as string} className="flex items-start gap-2">
                                <span className="w-[5.5rem] shrink-0 pt-0.5 text-[10px] font-semibold uppercase leading-5 tracking-wider text-slate-500">{label as string}</span>
                                <VariantValues items={items as string[]} mono={mono as boolean} />
                              </div>
                            ))}
                          </div>
                        ) : <span className="text-[13px] text-slate-600">—</span>}
                      </td>


                      {/* Actions — sticky, opaque bg to match card */}
                      <td className="sm:sticky right-0 z-10 group-hover:z-20 focus-within:z-20 bg-[#111827] group-hover:bg-[#161f2f] pl-4 pr-6 py-3 align-middle border-l border-b border-slate-800/60 transition-colors duration-150">
                        <div className="flex items-center justify-center gap-1">
                          <TooltipButton icon={Eye} label="View Details" tone="view" onClick={() => setViewProduct(product)} />
                          <TooltipButton icon={Pencil} label="Edit Product" tone="edit" onClick={() => setEditProduct(product)} />
                          {isArchived ? (
                            <TooltipButton icon={RotateCcw} label="Restore Product" tone="archive" onClick={() => handleRestore(product)} />
                          ) : (
                            <TooltipButton icon={Archive} label="Archive Product" tone="archive" onClick={() => handleArchive(product)} />
                          )}
                          <TooltipButton icon={Trash2} label="Delete Product" tone="danger" alignEnd onClick={() => handleDelete(product)} />
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Footer */}
        {!loading && filtered.length > 0 && (
          <div className="px-4 py-3 border-t border-slate-800 bg-[#111827] flex items-center justify-between">
            <p className="text-[11px] text-slate-500">
              Showing <span className="text-slate-300 font-semibold">{(pageStart + 1).toLocaleString()}–{(pageStart + pageItems.length).toLocaleString()}</span>
              {" "}of <span className="text-slate-300 font-semibold">{filtered.length.toLocaleString()}</span>
              {filtered.length !== products.length && <> (from {products.length.toLocaleString()})</>}{" "}products
            </p>
            {pageCount > 1 && (
              <nav aria-label="Catalog pages" className="flex items-center gap-1.5 text-xs text-slate-300">
                <button onClick={() => goToPage(currentPage - 1)} disabled={currentPage === 0} aria-label="Previous page"
                  className="inline-flex h-8 items-center gap-1 px-2.5 rounded-lg border border-slate-700 hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed"><ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" /><span className="hidden sm:inline">Previous</span></button>
                {pageList(currentPage, pageCount).map((p, i) => p === null
                  ? <span key={"gap" + i} aria-hidden="true" className="px-1 text-slate-500">…</span>
                  : <button key={p} onClick={() => goToPage(p)} aria-label={`Page ${p + 1}`} aria-current={p === currentPage ? "page" : undefined}
                    className={`h-8 min-w-8 px-2 rounded-lg border tabular-nums ${p === currentPage ? "border-indigo-400/60 bg-indigo-500/15 text-indigo-200" : "border-slate-700 hover:bg-slate-800"}`}>{p + 1}</button>)}
                <button onClick={() => goToPage(currentPage + 1)} disabled={currentPage >= pageCount - 1} aria-label="Next page"
                  className="inline-flex h-8 items-center gap-1 px-2.5 rounded-lg border border-slate-700 hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed"><span className="hidden sm:inline">Next</span><ChevronRight className="w-3.5 h-3.5" aria-hidden="true" /></button>
              </nav>
            )}
          </div>
        )}
      </div>

      {/* View Modal */}
      {viewProduct && <ViewModal product={viewProduct} onClose={() => setViewProduct(null)} />}

      {/* Edit Modal */}
      {editProduct && (
        <EditModal
          product={editProduct}
          onClose={() => setEditProduct(null)}
          onSaved={handleSaved}
        />
      )}

      {/* Add Product Modal */}
      {showAddModal && (
        <AddProductModal
          onClose={() => setShowAddModal(false)}
          onAdded={handleAdded}
          existingProducts={products}
        />
      )}

      {/* Merge Selected Modal */}
      {showManualMerge && (
        <ManualMergeModal
          items={products.filter(p => picked.has(p.id)).map(p => ({ id: p.id, name: getProductName(p), brand: getBrand(p),
            segment: p.segment, image_url: productImageSource(p), variants: p.variants }))}
          onClose={() => setShowManualMerge(false)}
          onFinished={message => { setShowManualMerge(false); setPicked(new Set()); setImportNotice(message); void fetchProducts(); }}
        />
      )}

      {/* Merge Duplicates Modal */}
      {showMergeModal && (
        <MergeDuplicatesModal
          onClose={() => setShowMergeModal(false)}
          onFinished={message => { setShowMergeModal(false); setImportNotice(message); void fetchProducts(); }}
        />
      )}

      {/* Import CSV Modal */}
      {showImportModal && (
        <ImportCsvModal
          onClose={() => setShowImportModal(false)}
          onImported={() => { void fetchProducts(); }}
          onFinished={message => { setShowImportModal(false); setImportNotice(message); }}
        />
      )}

    </div>
  );
}

// ─── CSV Import Modal ─────────────────────────────────────────────────────────

