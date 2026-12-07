import { createHash } from 'node:crypto';
import { comparisonText, normalizeDisplayText, normalizeSegment, normalizeSku, normalizeStoreType, productIdentityKeys, projectProduct, withoutPrices,
  MAX_PRODUCT_STORES, STORE_TYPES } from './product-contract.js';
import { normalizeProductImageUrl, submissionError } from './product-submission-contract.js';

export const catalogError = (status, message) => submissionError(status, message);
// Pure functions of a string, called for every product on every catalog write:
// remember results (bounded) so large catalogs are not re-hashed per write.
function remembered(fn, limit = 200000) {
  const cache = new Map();
  return value => {
    if (typeof value !== 'string') return fn(value);
    if (cache.has(value)) return cache.get(value);
    if (cache.size >= limit) cache.clear();
    const result = fn(value);
    cache.set(value, result);
    return result;
  };
}
const hashIdentity = remembered(key => createHash('sha256').update(JSON.stringify(key)).digest('hex'));
export const identityId = key => hashIdentity(key);
export const catalogDigest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const plainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));

// Internal service/test dependency only. Production always defaults to identityId.
// Evidence is compared byte-for-byte; the document ID is never proof of identity.
const validIdentityEvidence = remembered(identity => checkIdentityEvidence(identity));
function checkIdentityEvidence(identity) {
  if (typeof identity !== 'string') return false;
  if (identity.startsWith('sku:')) return !!normalizeSku(identity.slice(4)) && normalizeSku(identity.slice(4)) === identity.slice(4);
  if (!identity.startsWith('fallback:')) return false;
  try {
    const value = JSON.parse(identity.slice(9));
    return plainObject(value) && ['segment', 'category', 'brand', 'name', 'size', 'capacity']
      .every(field => typeof value[field] === 'string') && !!value.name
      && Array.isArray(value.variants) && value.variants.every(token => typeof token === 'string');
  } catch { return false; }
}
export function reservationIntegrityProblems(bindings, reservations = [], deriveReservationId = identityId) {
  const problems = [], identitiesById = new Map(), wantedById = new Map();
  const remember = (id, identity) => {
    if (!validIdentityEvidence(identity) || typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,180}$/u.test(id)) {
      problems.push({ id, kind: 'RESERVATION_EVIDENCE_CONFLICT' }); return;
    }
    const previous = identitiesById.get(id);
    if (previous !== undefined && previous !== identity) {
      problems.push({ id, kind: 'RESERVATION_ID_COLLISION', identities: [previous, identity] });
    } else identitiesById.set(id, identity);
    if (deriveReservationId(identity) !== id) problems.push({ id, kind: 'RESERVATION_EVIDENCE_CONFLICT', identity });
  };
  for (const binding of bindings) {
    remember(binding.id, binding.identity);
    wantedById.set(binding.id, binding);
  }
  for (const { id, data } of reservations) {
    remember(id, data?.identity);
    const wanted = wantedById.get(id);
    if (!plainObject(data) || typeof data.productId !== 'string' || !data.productId
      || !['bound', 'retired', 'deleted', undefined].includes(data.state)
      || (wanted && (data.identity !== wanted.identity || data.productId !== wanted.productId || (data.state && data.state !== 'bound')))
      || (!wanted && (!data.state || data.state === 'bound'))) {
      problems.push({ id, kind: 'RESERVATION_CONFLICT' });
    }
  }
  return problems;
}
export function reservationIntegrityError(problems) {
  const error = catalogError(409, 'Reservation integrity conflict; operator review required.');
  error.code = problems.some(problem => problem.kind === 'RESERVATION_ID_COLLISION')
    ? 'RESERVATION_ID_COLLISION' : 'RESERVATION_INTEGRITY_CONFLICT';
  // Local operator diagnostics, deliberately not serialized by HTTP handlers.
  error.problems = problems;
  return error;
}
export function onlyFields(value, fields) {
  if (!plainObject(value) || Object.keys(value).some(key => !fields.includes(key))) throw catalogError(400, 'Unsupported request fields.');
}
function text(value, field, maximum, required = false) {
  if (typeof value !== 'string' || value.length > maximum || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw catalogError(400, `Invalid ${field}.`);
  }
  const result = normalizeDisplayText(value) || '';
  if (required && !result) throw catalogError(400, `Missing ${field}.`);
  return result;
}
function safePayload(value, depth = 0) {
  if (depth > 8) throw catalogError(400, 'Variant payload is too deeply nested.');
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (Array.isArray(value)) { value.forEach(v => safePayload(v, depth + 1)); return; }
  if (plainObject(value)) {
    for (const [key, val] of Object.entries(value)) {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) throw catalogError(400, 'Unsupported variant key.');
      safePayload(val, depth + 1);
    }
    return;
  }
  throw catalogError(400, 'Invalid variant payload.');
}

// Where the product is sold (see STORE_TYPES in product-contract.js). Strict: an
// unknown field or store type, a bad stock value or the same store and branch twice
// is refused with a message that says which entry is wrong.
export function validateStores(value) {
  if (!Array.isArray(value)) throw catalogError(400, 'stores must be a list.');
  if (value.length > MAX_PRODUCT_STORES) throw catalogError(400, `A product can list at most ${MAX_PRODUCT_STORES} stores.`);
  const seen = new Set();
  return value.map((entry, index) => {
    const at = `Store ${index + 1}`;
    if (!plainObject(entry)) throw catalogError(400, `${at} is not valid.`);
    const unknown = Object.keys(entry).filter(key => !['store', 'branch', 'location', 'storeType', 'stock'].includes(key));
    if (unknown.length) throw catalogError(400, `${at}: unknown field ${unknown[0]}. Use store, branch, location, storeType and stock.`);
    const result = { store: text(entry.store ?? '', `${at} name`, 120, true) };
    const branch = entry.branch === undefined ? '' : text(entry.branch, `${at} branch`, 120);
    const location = entry.location === undefined ? '' : text(entry.location, `${at} location`, 200);
    if (branch) result.branch = branch;
    if (location) result.location = location;
    if (entry.storeType !== undefined && entry.storeType !== '') {
      const storeType = normalizeStoreType(entry.storeType);
      if (!storeType) throw catalogError(400, `${at}: store type must be one of ${STORE_TYPES.join(', ')}.`);
      result.storeType = storeType;
    }
    if (entry.stock !== undefined && entry.stock !== '') {
      const stock = typeof entry.stock === 'string' && /^\d{1,9}$/u.test(entry.stock.trim()) ? Number(entry.stock.trim()) : entry.stock;
      if (!Number.isSafeInteger(stock) || stock < 0) throw catalogError(400, `${at}: stock must be a whole number of 0 or more.`);
      result.stock = stock;
    }
    const key = `${comparisonText(result.store)}|${comparisonText(result.branch)}`;
    if (seen.has(key)) throw catalogError(400, `${at}: ${result.store}${result.branch ? ` (${result.branch})` : ''} is listed twice.`);
    seen.add(key);
    return result;
  });
}

// Combines two store lists, matching entries by store + branch (ignoring case).
//   overwrite: the incoming values replace the existing ones (CSV import); otherwise
//   they only fill fields the existing entry lacks (merging duplicate products).
// A blank incoming value never clears anything. `changes` collects readable lines.
// Returns the combined list, or null when nothing changed.
export function mergeStoreLists(existing, incoming, { overwrite = false, changes = [] } = {}) {
  const stores = (Array.isArray(existing) ? existing : []).map(entry => ({ ...entry }));
  const keyOf = entry => `${comparisonText(entry.store)}|${comparisonText(entry.branch)}`;
  const label = entry => `${entry.store}${entry.branch ? ` (${entry.branch})` : ''}`;
  let changed = false;
  for (const entry of Array.isArray(incoming) ? incoming : []) {
    if (!entry?.store) continue;
    const target = stores.find(item => keyOf(item) === keyOf(entry));
    if (!target) {
      stores.push({ ...entry });
      changes.push(`adds store ${label(entry)}`);
      changed = true;
      continue;
    }
    for (const field of ['location', 'storeType', 'stock']) {
      const value = entry[field];
      if (value === undefined || value === '' || value === target[field]) continue;
      if (!overwrite && target[field] !== undefined && target[field] !== '') continue;
      changes.push(`${label(target)} ${field}: ${target[field] ?? 'none'} → ${value}`);
      target[field] = value;
      changed = true;
    }
  }
  if (stores.length > MAX_PRODUCT_STORES) throw catalogError(409, `A product can list at most ${MAX_PRODUCT_STORES} stores.`);
  return changed ? stores : null;
}

// Canonical identity remains exclusively productIdentityKeys from Phase 1.
export function validateCatalogProduct(input, previous = null) {
  onlyFields(input, ['name', 'brand', 'segment', 'category', 'description', 'sku', 'variants', 'image_url', 'image_asset_id', 'status', 'stores']);
  if (Object.values(input).some(value => value === null || value === undefined)) throw catalogError(400, 'Product fields cannot be null or undefined.');
  const old = previous ? projectProduct(previous) : null;
  const result = {};
  if (Object.hasOwn(input, 'image_asset_id')) {
    if (typeof input.image_asset_id !== 'string' || (input.image_asset_id && !/^[a-f0-9]{64}$/u.test(input.image_asset_id))) throw catalogError(400, 'Invalid image asset ID.');
    result.image_asset_id = input.image_asset_id;
  }
  for (const [field, maximum, required] of [['name', 160, true], ['brand', 120, false], ['category', 120, true],
    ['description', 4000, false], ['sku', 120, false]]) {
    // Do not materialize a projected variant SKU as a new root SKU on edits.
    const fallback = field === 'sku' ? (previous?.sku ?? '') : (old?.[field] ?? '');
    result[field] = text(input[field] ?? fallback, field, maximum, required);
  }
  result.segment = normalizeSegment(input.segment ?? old?.segment);
  if (!result.segment) throw catalogError(400, 'Segment must be Grocery, Pharmacy or Hardware.');
  try { result.image_url = normalizeProductImageUrl(input.image_url ?? old?.image_url ?? ''); }
  catch (error) { throw catalogError(400, error.message); }
  result.status = input.status ?? previous?.status ?? 'Active';
  if (!['Active', 'Archived', 'Inactive'].includes(result.status)) throw catalogError(400, 'Invalid product status.');
  result.is_active = result.status === 'Active';
  if (Object.hasOwn(input, 'stores')) result.stores = validateStores(input.stores);
  const variants = input.variants ?? previous?.variants ?? old?.variantPayloads;
  if (!Array.isArray(variants) || !variants.length || variants.length > 50) throw catalogError(400, 'Provide 1–50 variants.');
  result.variants = variants.map(variant => {
    if (!plainObject(variant)) throw catalogError(400, 'Invalid variant.');
    safePayload(variant);
    // Preserve arbitrary Phase 1 payload fields and valid existing value types.
    for (const key of ['flavor', 'size', 'dosage', 'form', 'specs', 'dimensions', 'value', 'variantName', 'sku', 'expirationDate']) {
      if (variant[key] !== undefined) text(variant[key], key, 200);
    }
    if (variant.image_url !== undefined) {
      try { normalizeProductImageUrl(variant.image_url); } catch { throw catalogError(400, 'Invalid variant image URL.'); }
    }
    // A variant may carry its own uploaded photo (bound to the product when saved).
    if (variant.image_asset_id !== undefined && (typeof variant.image_asset_id !== 'string'
      || (variant.image_asset_id && !/^[a-f0-9]{64}$/u.test(variant.image_asset_id)))) throw catalogError(400, 'Invalid variant image asset ID.');
    // Products have no price: any price on a variant is dropped, never stored.
    return withoutPrices(structuredClone(variant));
  });
  if (JSON.stringify(result).length > 100000) throw catalogError(400, 'Product payload is too large.');
  const candidate = { ...previous, ...result };
  if (!productIdentityKeys(candidate).length) throw catalogError(400, 'Product has no canonical identity.');
  return result;
}
export function brandNameKey(product) {
  const canonical = projectProduct(product);
  return canonical?.name && canonical.brand
    ? JSON.stringify([comparisonText(canonical.brand), comparisonText(canonical.name)]) : null;
}
export function possibleDuplicates(product, records, excludedId = null) {
  const group = brandNameKey(product), keys = new Set(productIdentityKeys(product));
  return group ? records.filter(record => record.id !== excludedId && brandNameKey(record.data) === group
    && !productIdentityKeys(record.data).some(key => keys.has(key))).map(record => record.id).sort() : [];
}
