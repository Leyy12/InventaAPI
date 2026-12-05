import {
  comparisonText,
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

// Splits the catalog into pages. Free plans get at most 50 products per response
// and page through the rest with ?page=N; paid plans get everything by default, or
// an explicit ?perPage of up to 250. Out-of-range pages are moved into range.
export function paginateCatalog(products, { isFreePlan, page: rawPage, perPage: rawPerPage } = {}) {
  const totalBeforePage = products.length;
  const maxPerPage = isFreePlan ? 50 : null; // null = no cap for paid plans
  const requestedPage = parseInt(rawPage, 10);
  const requestedPerPage = parseInt(rawPerPage, 10);

  let perPage;
  if (isFreePlan) {
    perPage = (!isNaN(requestedPerPage) && requestedPerPage >= 1) ? Math.min(requestedPerPage, maxPerPage) : maxPerPage;
  } else {
    perPage = (!isNaN(requestedPerPage) && requestedPerPage >= 1)
      ? Math.min(requestedPerPage, 250)
      : Math.max(totalBeforePage, 1);
  }

  const totalPages = Math.max(1, Math.ceil(totalBeforePage / perPage));
  const page = (!isNaN(requestedPage) && requestedPage >= 1) ? Math.min(requestedPage, totalPages) : 1;
  const startIndex = (page - 1) * perPage;
  const pageSlice = products.slice(startIndex, startIndex + perPage);
  return { totalBeforePage, maxPerPage, perPage, totalPages, page, startIndex, pageSlice };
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
    availableToConsumerSince: availabilityIso(availability?.availableSince),
  });
}
