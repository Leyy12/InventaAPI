import {
  comparisonText,
  normalizeStoreType,
  projectProduct,
  withoutPrices,
} from './product-contract.js';

import { restrictedSegmentAccount, activeCustomerSegment } from './customer-segment.js';

function legacyProductDocumentId(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (typeof value.id !== 'string') return null;
  const id = value.id.trim();
  if (!id || id === '.' || id === '..' || id.includes('/') || /[\u0000-\u001f\u007f]/u.test(id)) return null;
  return id;
}

export function authorizedProductIds(apiKeyData = {}) {
  const fullProducts = Array.isArray(apiKeyData.linkedProductIds) ? apiKeyData.linkedProductIds : [];
  const legacyProducts = Array.isArray(apiKeyData.linkedProducts)
    ? apiKeyData.linkedProducts.map(legacyProductDocumentId).filter(Boolean)
    : [];
  const partialProducts = apiKeyData.linkedVariantSelections && typeof apiKeyData.linkedVariantSelections === 'object'
    ? Object.keys(apiKeyData.linkedVariantSelections)
    : [];
  return [...new Set([...fullProducts, ...legacyProducts, ...partialProducts]
    .filter(id => typeof id === 'string' && id.trim())
    .map(id => id.trim()))];
}

// ?brand=, ?store= and ?store_type= on the catalog. brand and store match the whole
// name, ignoring case and extra spaces (accents count: "Nestle" is not "Nestlé").
// store_type takes the same spellings as the admin form. When store or store_type is
// given, each product's stores list is narrowed to the stores that matched.
export function filterCatalogProducts(products, { brand = '', store = '', storeType = '' } = {}) {
  const wantedBrand = comparisonText(brand);
  const wantedStore = comparisonText(store);
  const wantedType = storeType ? normalizeStoreType(storeType) : null;
  const byStore = !!wantedStore || !!wantedType;
  const result = [];
  for (const product of products) {
    if (wantedBrand && comparisonText(product.brand) !== wantedBrand) continue;
    if (!byStore) { result.push(product); continue; }
    const stores = (product.stores || []).filter(entry =>
      (!wantedStore || comparisonText(entry.store) === wantedStore)
      && (!wantedType || entry.storeType === wantedType));
    if (stores.length) result.push({ ...product, stores });
  }
  return result;
}

// The brands and stores in a key's catalog, with how many products each has, for
// GET /daas/v1/brands and /daas/v1/stores. Sorted by name; spelling as first seen.
export function catalogBrands(products) {
  const brands = new Map();
  for (const product of products) {
    const key = comparisonText(product.brand);
    if (!key) continue;
    const entry = brands.get(key) || { brand: product.brand, products: 0 };
    entry.products += 1;
    brands.set(key, entry);
  }
  return [...brands.values()].sort((a, b) => comparisonText(a.brand).localeCompare(comparisonText(b.brand)));
}
export function catalogStores(products) {
  const stores = new Map();
  for (const product of products) {
    const counted = new Set();
    for (const entry of product.stores || []) {
      const key = `${comparisonText(entry.store)}|${comparisonText(entry.branch)}`;
      const row = stores.get(key) || { store: entry.store, branch: entry.branch ?? null, location: entry.location ?? null,
        storeType: entry.storeType ?? null, products: 0 };
      if (!row.location && entry.location) row.location = entry.location;
      if (!row.storeType && entry.storeType) row.storeType = entry.storeType;
      if (!counted.has(key)) { row.products += 1; counted.add(key); }
      stores.set(key, row);
    }
  }
  return [...stores.values()].sort((a, b) => comparisonText(a.store).localeCompare(comparisonText(b.store))
    || comparisonText(a.branch).localeCompare(comparisonText(b.branch)));
}

function matchesSearch(product, searchQuery) {
  const query = comparisonText(searchQuery);
  if (!query) return true;
  return [
    product.name,
    product.description,
    product.category,
    product.brand,
    product.sku,
    ...(product.identityKeys || []).filter(key => key.startsWith('sku:')).map(key => key.slice(4)),
  ].some(value => comparisonText(value).includes(query));
}

/**
 * Resolves product IDs from the API-key relationship on every call. A legacy
 * linkedProducts entry may contribute only its stored stored document ID;
 * all embedded product fields are ignored so an existing key always sees the
 * current eligible product document.
 */
export async function resolveCurrentCatalogProducts({
  apiKeyData,
  loadProductById,
  userData = null,
  searchQuery = '',
}) {
  if (typeof loadProductById !== 'function') {
    throw new TypeError('loadProductById must be a function.');
  }

  const productIds = authorizedProductIds(apiKeyData);
  const loaded = await Promise.all(productIds.map(async id => ({ id, value: await loadProductById(id) })));
  let products = loaded
    .filter(({ value }) => value && typeof value === 'object')
    .map(({ id, value }) => projectProduct(value, id))
    .filter(product => product?.visibility.visible === true);

  if (userData && restrictedSegmentAccount(userData)) {
    const selectedSegment = activeCustomerSegment(userData);
    products = selectedSegment
      ? products.filter(product => product.segment === selectedSegment)
      : [];
  }

  return {
    productIds,
    products: products.filter(product => matchesSearch(product, searchQuery)),
  };
}

function variantIdentifier(variant) {
  return `${variant.flavor || ''}|${variant.size || ''}`;
}


function availabilityIso(value) {
  if (!value) return null;
  try {
    const resolved = typeof value.toDate === 'function' ? value.toDate() : new Date(value);
    return Number.isNaN(resolved.getTime()) ? null : resolved.toISOString();
  } catch {
    return null;
  }
}

export function formatDaaSProduct(product, {
  selectedVariants = null,
  availability = null,
} = {}) {
  const hasPartialSelection = Array.isArray(selectedVariants) && selectedVariants.length > 0;
  const variantPayloads = Array.isArray(product.variantPayloads)
    ? product.variantPayloads
    : product.variants;
  const variants = hasPartialSelection
    ? variantPayloads.filter(variant => selectedVariants.includes(variantIdentifier(variant)))
    : [...variantPayloads];
  const baseVariant = variants[0] ?? null;

  return withoutPrices({
    id: product.id,
    sku: baseVariant?.sku || null,
    name: product.name,
    brand: product.brand || null,
    description: product.description || '',
    category: product.category,
    segment: product.segment,
    size: baseVariant?.size || null,
    image_url: product.image_url || '',
    metadata: product.metadata || {},
    tags: product.tags || [],
    // Each variant keeps its own image_url (when it has one); internal asset IDs stay private.
    variants: variants.map(variant => {
      if (!variant || typeof variant !== 'object' || !('image_asset_id' in variant)) return variant;
      const { image_asset_id: _asset, ...rest } = variant;
      return rest;
    }),
    expirationDate: baseVariant?.expirationDate || null,
    // Where it is sold, with each store's stock (narrowed by ?store= / ?store_type=).
    stores: Array.isArray(product.stores) ? product.stores : [],
    availableToConsumerSince: availabilityIso(availability?.availableSince),
  });
}
