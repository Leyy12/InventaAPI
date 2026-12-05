// Unit tests for the DaaS API Module: which products an API key may retrieve,
// searching, filtering and paging through them, and the structure of each product in the API
// response. Products come from an in-memory list, so no database is used.
import { describe, test, expect } from '@jest/globals';
import {
  authorizedProductIds, resolveCurrentCatalogProducts, formatDaaSProduct, paginateCatalog,
} from '../../services/daas-catalog.js';

const CATALOG = {
  crackers: {
    name: 'Cheese Crackers', brand: 'Crunchy', segment: 'Grocery', category: 'Snacks', status: 'Active',
    description: 'Baked crackers', image_url: 'https://images.example.com/crackers.jpg',
    variants: [
      { flavor: 'Cheese', size: '50g', sku: 'CR-50', price: 25 },
      { flavor: 'Cheese', size: '100g', sku: 'CR-100', price: 45 },
    ],
  },
  noodles: {
    name: 'Instant Noodles', brand: 'Quick', segment: 'Grocery', category: 'Noodles', status: 'Active',
    variants: [{ flavor: 'Beef', size: '60g', sku: 'NO-60' }],
  },
  paracetamol: {
    name: 'Paracetamol 500mg', brand: 'Pharma', segment: 'Pharmacy', category: 'Medicine', status: 'Active',
    variants: [{ dosage: '500mg', size: '10 tablets', sku: 'PA-10' }],
  },
  archived: {
    name: 'Old Biscuit', segment: 'Grocery', category: 'Snacks', status: 'Active', archived: true,
    variants: [{ size: '30g', sku: 'OB-30' }],
  },
  draft: {
    name: 'Draft Juice', segment: 'Grocery', category: 'Drinks', status: 'Draft',
    variants: [{ size: '1L', sku: 'DJ-1' }],
  },
};
const loadProductById = async id => (CATALOG[id] ? JSON.parse(JSON.stringify(CATALOG[id])) : null);
const key = ids => ({ linkedProductIds: ids });
const names = result => result.products.map(product => product.name).sort();

describe('products an API key may retrieve', () => {
  test('returns the product IDs linked to the key', () => {
    expect(authorizedProductIds(key(['crackers', 'noodles']))).toEqual(['crackers', 'noodles']);
  });
  test('removes duplicates and blank IDs', () => {
    expect(authorizedProductIds({ linkedProductIds: ['crackers', ' crackers ', '', 7], linkedVariantSelections: { noodles: ['x'] } }))
      .toEqual(['crackers', 'noodles']);
  });
  test('a key with no linked products retrieves nothing', async () => {
    expect(authorizedProductIds({})).toEqual([]);
    expect((await resolveCurrentCatalogProducts({ apiKeyData: {}, loadProductById })).products).toEqual([]);
  });
  test('retrieves only the linked products, not the whole catalog', async () => {
    const result = await resolveCurrentCatalogProducts({ apiKeyData: key(['crackers']), loadProductById });
    expect(names(result)).toEqual(['Cheese Crackers']);
  });
  test('hides archived and draft products even when they are linked', async () => {
    const result = await resolveCurrentCatalogProducts({ apiKeyData: key(['crackers', 'archived', 'draft']), loadProductById });
    expect(names(result)).toEqual(['Cheese Crackers']);
  });
  test('skips a linked product that was deleted', async () => {
    const result = await resolveCurrentCatalogProducts({ apiKeyData: key(['crackers', 'deleted-product']), loadProductById });
    expect(names(result)).toEqual(['Cheese Crackers']);
  });
  test('refuses to run without a product loader', async () => {
    await expect(resolveCurrentCatalogProducts({ apiKeyData: key(['crackers']) })).rejects.toThrow(TypeError);
  });
});

describe('searching and filtering', () => {
  const all = key(['crackers', 'noodles', 'paracetamol']);
  test.each([
    ['product name', 'noodles', ['Instant Noodles']],
    ['brand', 'crunchy', ['Cheese Crackers']],
    ['category', 'medicine', ['Paracetamol 500mg']],
    ['SKU', 'cr-100', ['Cheese Crackers']],
    ['upper-case text', 'CHEESE', ['Cheese Crackers']],
  ])('finds products by %s', async (_label, searchQuery, expected) => {
    expect(names(await resolveCurrentCatalogProducts({ apiKeyData: all, loadProductById, searchQuery }))).toEqual(expected);
  });
  test('an empty search returns every linked product', async () => {
    expect(names(await resolveCurrentCatalogProducts({ apiKeyData: all, loadProductById, searchQuery: '  ' })))
      .toEqual(['Cheese Crackers', 'Instant Noodles', 'Paracetamol 500mg']);
  });
  test('a search with no match returns no products', async () => {
    expect((await resolveCurrentCatalogProducts({ apiKeyData: all, loadProductById, searchQuery: 'laptop' })).products).toEqual([]);
  });
  test('a Free Trial account only sees products of its business segment', async () => {
    const result = await resolveCurrentCatalogProducts({
      apiKeyData: all, loadProductById, userData: { plan: 'Free', businessSegment: 'Pharmacy' },
    });
    expect(names(result)).toEqual(['Paracetamol 500mg']);
  });
});

describe('API response structure', () => {
  async function formatted(id, options) {
    const { products } = await resolveCurrentCatalogProducts({ apiKeyData: key([id]), loadProductById });
    return formatDaaSProduct(products[0], options);
  }
  test('each product has the documented fields', async () => {
    const product = await formatted('crackers');
    expect(Object.keys(product).sort()).toEqual([
      'availableToConsumerSince', 'category', 'description', 'expirationDate', 'id', 'image_url',
      'metadata', 'name', 'segment', 'size', 'sku', 'tags', 'variants',
    ]);
    expect(product).toMatchObject({
      id: 'crackers', name: 'Cheese Crackers', category: 'Snacks', segment: 'Grocery',
      sku: 'CR-50', size: '50g', image_url: 'https://images.example.com/crackers.jpg',
    });
    expect(product.variants).toHaveLength(2);
  });
  test('prices are never sent in the API response', async () => {
    const product = await formatted('crackers');
    expect(JSON.stringify(product)).not.toMatch(/price/i);
  });
  test('a key linked to one variant receives only that variant', async () => {
    const product = await formatted('crackers', { selectedVariants: ['Cheese|100g'] });
    expect(product.variants.map(variant => variant.sku)).toEqual(['CR-100']);
    expect(product.sku).toBe('CR-100');
  });
  test('the date a product became available is sent as an ISO date', async () => {
    const product = await formatted('noodles', { availability: { availableSince: '2026-11-01T08:00:00Z' } });
    expect(product.availableToConsumerSince).toBe('2026-11-01T08:00:00.000Z');
  });
  test('an invalid availability date is sent as null', async () => {
    const product = await formatted('noodles', { availability: { availableSince: 'not a date' } });
    expect(product.availableToConsumerSince).toBeNull();
  });
});

describe('pagination', () => {
  const products = Array.from({ length: 120 }, (_, i) => ({ id: `product-${i + 1}` }));
  const ids = result => result.pageSlice.map(product => product.id);
  test('a Free Trial response holds at most 50 products', () => {
    const result = paginateCatalog(products, { isFreePlan: true });
    expect(result).toMatchObject({ page: 1, perPage: 50, totalPages: 3, totalBeforePage: 120 });
    expect(ids(result)).toHaveLength(50);
    expect(ids(result)[0]).toBe('product-1');
  });
  test('page 2 continues where page 1 ended', () => {
    const result = paginateCatalog(products, { isFreePlan: true, page: '2' });
    expect(ids(result)[0]).toBe('product-51');
    expect(ids(result).at(-1)).toBe('product-100');
  });
  test('the last page holds the remaining products', () => {
    expect(ids(paginateCatalog(products, { isFreePlan: true, page: '3' }))).toHaveLength(20);
  });
  test('a Free Trial cannot ask for more than 50 per page', () => {
    expect(paginateCatalog(products, { isFreePlan: true, perPage: '500' }).perPage).toBe(50);
  });
  test('a smaller page size is accepted', () => {
    const result = paginateCatalog(products, { isFreePlan: true, perPage: '10', page: '4' });
    expect(result).toMatchObject({ perPage: 10, totalPages: 12 });
    expect(ids(result)[0]).toBe('product-31');
  });
  test('a paid plan receives every product by default', () => {
    const result = paginateCatalog(products, { isFreePlan: false });
    expect(result).toMatchObject({ totalPages: 1, perPage: 120 });
    expect(ids(result)).toHaveLength(120);
  });
  test('a paid plan page size is capped at 250', () => {
    expect(paginateCatalog(products, { isFreePlan: false, perPage: '1000' }).perPage).toBe(250);
  });
  test.each([['0'], ['-3'], ['abc'], [undefined]])('an invalid page %p returns page 1', page => {
    expect(paginateCatalog(products, { isFreePlan: true, page }).page).toBe(1);
  });
  test('a page past the end returns the last page', () => {
    expect(paginateCatalog(products, { isFreePlan: true, page: '99' }).page).toBe(3);
  });
  test('an empty catalog returns one empty page', () => {
    const result = paginateCatalog([], { isFreePlan: false });
    expect(result).toMatchObject({ page: 1, totalPages: 1 });
    expect(result.pageSlice).toEqual([]);
  });
});
