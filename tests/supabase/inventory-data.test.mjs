// Store-level inventory data (checklist item 8): brand and stores on each product,
// the ?brand=, ?store= and ?store_type= catalog filters, and GET /daas/v1/brands and
// /daas/v1/stores. The rules run without a database; the API tests need
// TEST_DATABASE_URL (a database with supabase/migrations applied) and are skipped otherwise.
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeStoreType, projectProduct, projectStores, STORE_TYPES } from '../../services/product-contract.js';
import { validateStores, validateCatalogProduct } from '../../services/catalog-contract.js';
import { filterCatalogProducts, catalogBrands, catalogStores, formatDaaSProduct } from '../../services/daas-catalog.js';

const url = process.env.TEST_DATABASE_URL;
const skip = url ? false : 'TEST_DATABASE_URL not set';
const refused = (fn, pattern) => assert.throws(fn, error => error.status === 400 && pattern.test(error.message));

test('store types: the five types and their common spellings', () => {
  assert.deepEqual(STORE_TYPES, ['supermarket', 'convenience', 'pharmacy', 'hardware', 'membership']);
  for (const [input, type] of [['Supermarket', 'supermarket'], ['grocery store', 'supermarket'], ['Sari-sari store', 'convenience'],
    ['Convenience Store', 'convenience'], ['Drugstore', 'pharmacy'], ['Hardware Store', 'hardware'], ['Warehouse Club', 'membership'],
    ['membership/warehouse', 'membership'], ['  MEMBERSHIP  ', 'membership']]) assert.equal(normalizeStoreType(input), type, input);
  for (const input of ['Toys', '', '   ', null, 3]) assert.equal(normalizeStoreType(input), null);
});

test('saving a product: stores are checked strictly, with a message that names the entry', () => {
  assert.deepEqual(validateStores([{ store: ' SM  Supermarket ', branch: 'Makati', location: 'Makati City', storeType: 'Grocery Store', stock: '120' },
    { store: 'S&R', storeType: 'warehouse club', stock: 0 }]), [
    { store: 'SM Supermarket', branch: 'Makati', location: 'Makati City', storeType: 'supermarket', stock: 120 },
    { store: 'S&R', storeType: 'membership', stock: 0 }]);
  refused(() => validateStores('SM'), /must be a list/u);
  refused(() => validateStores([{ branch: 'Makati' }]), /Missing Store 1 name/u);
  refused(() => validateStores([{ store: 'A', storeType: 'toys' }]), /Store 1: store type must be one of/u);
  refused(() => validateStores([{ store: 'A', stock: -1 }]), /Store 1: stock must be a whole number/u);
  refused(() => validateStores([{ store: 'A', stock: 1.5 }]), /stock must be a whole number/u);
  refused(() => validateStores([{ store: 'A', price: 10 }]), /Store 1: unknown field price/u);
  refused(() => validateStores([{ store: 'A', branch: 'X' }, { store: 'a', branch: ' x ' }]), /Store 2: a \(x\) is listed twice/u);
  refused(() => validateStores(Array.from({ length: 51 }, (_, i) => ({ store: `S${i}` }))), /at most 50 stores/u);
  // Same store, different branches is fine.
  assert.equal(validateStores([{ store: 'A', branch: 'X' }, { store: 'A', branch: 'Y' }]).length, 2);
  const product = validateCatalogProduct({ name: 'Milo 1kg', brand: 'Nestlé', segment: 'Grocery', category: 'Beverages',
    variants: [{ sku: 'MILO-1KG', size: '1kg' }], stores: [{ store: 'Puregold', storeType: 'supermarket', stock: 4 }] });
  assert.deepEqual(product.stores, [{ store: 'Puregold', storeType: 'supermarket', stock: 4 }]);
  // An edit without stores leaves them out of the change (the saved ones are kept).
  assert.equal('stores' in validateCatalogProduct({ name: 'Milo 1kg' }, { ...product }), false);
});

test('reading a product: stored stores are read leniently, never failing the product', () => {
  assert.deepEqual(projectStores([{ store: 'A', storeType: 'unknown', stock: -3, extra: 1 }, { store: '' }, 'x', { store: 'B', stock: 2 }]),
    [{ store: 'A' }, { store: 'B', stock: 2 }]);
  assert.deepEqual(projectStores(undefined), []);
  const canonical = projectProduct({ name: 'X', brand: 'B', segment: 'Grocery', category: 'C', status: 'active', variants: [{ sku: 'X1' }],
    stores: [{ store: 'SM', storeType: 'supermarket' }] }, 'x');
  assert.deepEqual(canonical.stores, [{ store: 'SM', storeType: 'supermarket' }]);
  const sent = formatDaaSProduct(canonical);
  assert.equal(sent.brand, 'B');
  assert.deepEqual(sent.stores, [{ store: 'SM', storeType: 'supermarket' }]);
  assert.equal(formatDaaSProduct({ ...canonical, brand: null, stores: undefined }).brand, null);
});

const sample = [
  { id: 'a', brand: 'Nestlé', stores: [{ store: 'SM Supermarket', branch: 'Makati', storeType: 'supermarket', stock: 5 },
    { store: 'S&R', storeType: 'membership', stock: 40 }] },
  { id: 'b', brand: 'nestlé', stores: [{ store: 'SM Supermarket', branch: 'Cebu', storeType: 'supermarket' }] },
  { id: 'c', brand: 'Unilever', stores: [{ store: '7-Eleven', storeType: 'convenience', stock: 2 }] },
  { id: 'd', brand: null, stores: [] },
];
const ids = list => list.map(product => product.id);

test('catalog filters: brand, store and store type, alone and together', () => {
  assert.deepEqual(ids(filterCatalogProducts(sample, {})), ['a', 'b', 'c', 'd']);
  assert.deepEqual(ids(filterCatalogProducts(sample, { brand: 'NESTLÉ' })), ['a', 'b']);
  assert.deepEqual(ids(filterCatalogProducts(sample, { brand: 'Nestle' })), []);
  assert.deepEqual(ids(filterCatalogProducts(sample, { store: 'sm  supermarket' })), ['a', 'b']);
  assert.deepEqual(ids(filterCatalogProducts(sample, { storeType: 'warehouse club' })), ['a']);
  assert.deepEqual(ids(filterCatalogProducts(sample, { brand: 'unilever', storeType: 'supermarket' })), []);
  // Only the stores that matched are kept on each product.
  assert.deepEqual(filterCatalogProducts(sample, { storeType: 'membership' })[0].stores, [{ store: 'S&R', storeType: 'membership', stock: 40 }]);
  assert.equal(sample[0].stores.length, 2, 'the input is not changed');
});

test('brand and store lists count products, merging spellings that differ only in case', () => {
  assert.deepEqual(catalogBrands(sample), [{ brand: 'Nestlé', products: 2 }, { brand: 'Unilever', products: 1 }]);
  assert.deepEqual(catalogStores(sample), [
    { store: '7-Eleven', branch: null, location: null, storeType: 'convenience', products: 1 },
    { store: 'S&R', branch: null, location: null, storeType: 'membership', products: 1 },
    { store: 'SM Supermarket', branch: 'Cebu', location: null, storeType: 'supermarket', products: 1 },
    { store: 'SM Supermarket', branch: 'Makati', location: null, storeType: 'supermarket', products: 1 },
  ]);
});

// ---- CSV import, preview then commit (in-memory store, as tests/adviser/r3) --------
for (const merge of [true, false]) {
  test(`CSV import${merge ? ' (admin panel, merge)' : ''}: one store per row builds up each product's stores`, async () => {
    const { createCatalogHandlers } = await import('../../services/catalog-management.js');
    const { memoryStore, invoke } = await import('../adviser/r2a/memory-store.mjs');
    const db = memoryStore({ 'users/admin': { role: 'Admin' } }, { queryConflicts: false });
    let serial = 0;
    const handlers = createCatalogHandlers({ getDb: () => db, now: () => new Date('2026-12-07T08:00:00Z'), makeId: () => `inv-${++serial}`,
      verifyIdToken: async token => ({ uid: token }) });
    const call = (name, body) => invoke(handlers[name], { body, token: 'admin' });
    const header = ['name', 'brand', 'category', 'segment', 'size', 'sku', 'store', 'branch', 'location', 'store_type', 'store_stock'];
    const milo = ['Milo', 'Nestlé', 'Beverages', 'Grocery', '1kg', 'MILO-1KG'];
    const first = await call('preview', { rows: [header,
      [...milo, 'SM Supermarket', 'Makati', 'Makati City', 'supermarket', '120'],
      [...milo, 'S&R', 'BGC', '', 'warehouse club', '1,300'],
      [...milo, 'Puregold', '', '', 'grocery store', ''],
      ['Bear Brand', 'Nestlé', 'Dairy', 'Grocery', '300g', 'BEAR-300', '', '', '', '', ''],
    ], ...(merge ? { options: { merge: true } } : {}) });
    assert.equal(first.statusCode, 200, JSON.stringify(first.body));
    assert.deepEqual(first.body.rows.map(row => row.status), ['NEW', 'UPDATE', 'UPDATE', 'NEW']);
    const done = await call('commit', { previewId: first.body.previewId, rows: [2, 3, 4, 5] });
    assert.deepEqual(done.body.results.map(row => row.status), ['IMPORTED', 'UPDATED', 'UPDATED', 'IMPORTED'], JSON.stringify(done.body));
    const saved = id => db.read(`products/${id}`);
    const miloId = done.body.results[0].productId;
    assert.deepEqual(saved(miloId).stores, [
      { store: 'SM Supermarket', branch: 'Makati', location: 'Makati City', storeType: 'supermarket', stock: 120 },
      { store: 'S&R', branch: 'BGC', storeType: 'membership', stock: 1300 },
      { store: 'Puregold', storeType: 'supermarket' }]);
    assert.equal(saved(done.body.results[3].productId).stores, undefined, 'a row without a store adds none');

    // A later file changes one store's stock and adds a branch; other stores are kept.
    const second = await call('preview', { rows: [header,
      [...milo, 'sm supermarket', 'makati', '', '', '95'],
      [...milo, 'SM Supermarket', 'Cebu', 'Cebu City', 'supermarket', '40'],
    ], ...(merge ? { options: { merge: true } } : {}) });
    assert.deepEqual(second.body.rows.map(row => row.status), ['UPDATE', 'UPDATE'], JSON.stringify(second.body.rows.map(row => row.reason)));
    assert.match(second.body.rows[0].reason, /SM Supermarket \(Makati\) stock: 120 → 95/u);
    await call('commit', { previewId: second.body.previewId, rows: [2, 3] });
    assert.deepEqual(saved(miloId).stores.map(entry => `${entry.store}|${entry.branch ?? ''}|${entry.stock ?? ''}`),
      ['SM Supermarket|Makati|95', 'S&R|BGC|1300', 'Puregold||', 'SM Supermarket|Cebu|40']);
  });
}

test('CSV import refuses store details without a store name, and unknown store types', async () => {
  const { previewCatalogImport } = await import('../../services/catalog-import.js');
  const result = previewCatalogImport([['name', 'category', 'segment', 'sku', 'store', 'branch', 'store_type', 'store_stock'],
    ['A', 'C', 'Grocery', 'A-1', '', 'Makati', '', ''],
    ['B', 'C', 'Grocery', 'B-1', 'SM', '', 'toy shop', ''],
    ['D', 'C', 'Grocery', 'D-1', 'SM', '', '', '-4']], []);
  assert.deepEqual(result.rows.map(row => row.status), ['INVALID', 'INVALID', 'INVALID']);
  assert.match(result.rows[0].reason, /store name is blank/u);
  assert.match(result.rows[1].reason, /store type must be one of/u);
  assert.match(result.rows[2].reason, /stock must be a whole number/u);
});

test('merging duplicate products keeps every store; the kept product\'s values win', async () => {
  const { mergeProductData } = await import('../../services/catalog-merge.js');
  const keeper = { name: 'Milo', brand: 'Nestlé', segment: 'Grocery', category: 'Beverages', variants: [{ size: '1kg' }],
    stores: [{ store: 'SM', stock: 5 }] };
  const { input } = mergeProductData(keeper, [{ id: 'd', data: { ...keeper, variants: [{ size: '300g' }],
    stores: [{ store: 'sm', stock: 9, storeType: 'supermarket' }, { store: 'S&R' }] } }], { name: 'Milo', brand: 'Nestlé' });
  assert.deepEqual(input.stores, [{ store: 'SM', stock: 5, storeType: 'supermarket' }, { store: 'S&R' }]);
});

// ---- Through the real API, against a real Postgres -------------------------------
const PRODUCTS = {
  'inv-milo': { name: 'Milo 1kg', brand: 'Nestlé', segment: 'Grocery', category: 'Beverages', status: 'active', variants: [{ sku: 'INV-MILO', size: '1kg', stock: 9 }],
    stores: [{ store: 'SM Supermarket', branch: 'Makati', location: 'Makati City', storeType: 'supermarket', stock: 120 },
      { store: 'S&R', branch: 'BGC', storeType: 'membership', stock: 300 }] },
  'inv-bear': { name: 'Bear Brand 300g', brand: 'Nestlé', segment: 'Grocery', category: 'Dairy', status: 'active', variants: [{ sku: 'INV-BEAR', size: '300g' }],
    stores: [{ store: '7-Eleven', storeType: 'convenience', stock: 12 }] },
  'inv-surf': { name: 'Surf Powder', brand: 'Unilever', segment: 'Grocery', category: 'Laundry', status: 'active', variants: [{ sku: 'INV-SURF', size: '1kg' }],
    stores: [{ store: 'SM Supermarket', branch: 'Cebu', storeType: 'supermarket', stock: 0 }] },
  'inv-bio': { name: 'Biogesic', brand: 'Unilab', segment: 'Pharmacy', category: 'Medicine', status: 'active', variants: [{ sku: 'INV-BIO', size: '10s' }],
    stores: [{ store: 'Mercury Drug', branch: 'Quezon Ave', storeType: 'pharmacy', stock: 50 }] },
  'inv-hammer': { name: 'Claw Hammer', brand: 'Stanley', segment: 'Hardware', category: 'Tools', status: 'active', variants: [{ sku: 'INV-HAMMER', size: '16oz' }] },
};
const UID = 'inv-customer';
let base, server, db, credential, keyId;

test.before(async () => {
  if (!url) return;
  Object.assign(process.env, { SUPABASE_DB_URL: url, PORT: '0', SUPABASE_URL: 'http://127.0.0.1:9', SUPABASE_PUBLISHABLE_KEY: 'test',
    SUPABASE_SECRET_KEY: 'test', PAYMONGO_MODE: 'test', PAYMONGO_SECRET_KEY: 'sk_test_inventory', PAYMONGO_WEBHOOK_SECRET: 'whsk_inventory',
    PAYMENT_CHECKOUT_INITIATION_HOLD: 'true', DATA_PROJECT_ID: 'inventaapi-staging' });
  const { getDataStore } = await import('../../database/data-store.js');
  const { issueCredential } = await import('../../services/api-key-security.js');
  db = getDataStore();
  for (const [id, data] of Object.entries(PRODUCTS)) await db.collection('products').doc(id).set(data);
  await db.collection('users').doc(UID).set({ uid: UID, email: `${UID}@inventory.test`, role: 'Developer', plan: 'Pro Max', apiRequestLimit: null,
    subscription_status: 'active', businessSegment: 'Grocery', selectedSegment: 'Grocery', emailVerified: true,
    subscriptionStartedAt: '2026-01-01T00:00:00.000Z', subscriptionExpiresAt: '2099-01-01T00:00:00.000Z' });
  await db.collection('account_request_contracts').doc(UID).set({ version: 1, plans: { pro_max: { version: 1, period: 'utc_daily', limit: null } } });
  const issued = issueCredential();
  await db.collection('api_keys').doc(issued.id).set({ ...issued.stored, userId: UID, status: 'active', name: 'Inventory key', linkedProductIds: Object.keys(PRODUCTS) });
  credential = issued.credential;
  keyId = issued.id;
  const { default: app } = await import('../../server.js');
  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  if (!url) return;
  server?.close();
  for (const id of Object.keys(PRODUCTS)) await db.collection('products').doc(id).delete();
  await db.collection('api_keys').doc(keyId).delete();
  await db.collection('users').doc(UID).delete();
  await db.terminate?.();
});

let seq = 0;
async function get(path) {
  const response = await fetch(`${base}${path}${path.includes('?') ? '&' : '?'}${path.startsWith('/daas/v1/catalog') ? `r=${seq += 1}` : ''}`,
    { headers: { 'x-api-key': credential } });
  return { status: response.status, body: await response.json() };
}
const catalogIds = body => body.products.map(product => product.id).sort();

test('catalog sends brand and stores, and filters by them', { skip }, async () => {
  const all = await get('/daas/v1/catalog');
  assert.equal(all.status, 200);
  const milo = all.body.products.find(product => product.id === 'inv-milo');
  assert.equal(milo.brand, 'Nestlé');
  assert.deepEqual(milo.stores, PRODUCTS['inv-milo'].stores);
  assert.deepEqual(all.body.products.find(product => product.id === 'inv-hammer').stores, []);

  assert.deepEqual(catalogIds((await get('/daas/v1/catalog?brand=nestl%C3%A9')).body), ['inv-bear', 'inv-milo']);
  assert.deepEqual(catalogIds((await get('/daas/v1/catalog?store=SM%20Supermarket')).body), ['inv-milo', 'inv-surf']);
  const membership = await get('/daas/v1/catalog?store_type=membership');
  assert.deepEqual(catalogIds(membership.body), ['inv-milo']);
  assert.deepEqual(membership.body.products[0].stores, [{ store: 'S&R', branch: 'BGC', storeType: 'membership', stock: 300 }]);
  assert.deepEqual(catalogIds((await get('/daas/v1/catalog?store_type=pharmacy&segment=Pharmacy')).body), ['inv-bio']);
  assert.deepEqual(catalogIds((await get('/daas/v1/catalog?brand=Nestl%C3%A9&store_type=convenience')).body), ['inv-bear']);
  assert.deepEqual((await get('/daas/v1/catalog?brand=NoSuchBrand')).body.products, []);
});

test('bad filter values are refused before the request is counted', { skip }, async () => {
  const bad = await get('/daas/v1/catalog?store_type=toys');
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, 'INVALID_STORE_TYPE');
  assert.match(bad.body.message, /supermarket, convenience, pharmacy, hardware, membership/u);
  assert.equal((await get(`/daas/v1/catalog?brand=${'x'.repeat(121)}`)).body.code, 'INVALID_BRAND');
  assert.equal((await get(`/daas/v1/catalog?store=${'x'.repeat(121)}`)).body.code, 'INVALID_STORE');
});

test('GET /daas/v1/brands and /daas/v1/stores list the key\'s own brands and stores', { skip }, async () => {
  const brands = await get('/daas/v1/brands');
  assert.equal(brands.status, 200);
  assert.equal(brands.body.success, true);
  assert.deepEqual(brands.body.brands, [{ brand: 'Nestlé', products: 2 }, { brand: 'Stanley', products: 1 },
    { brand: 'Unilab', products: 1 }, { brand: 'Unilever', products: 1 }]);
  assert.deepEqual((await get('/daas/v1/brands?segment=Pharmacy')).body.brands, [{ brand: 'Unilab', products: 1 }]);
  const stores = await get('/daas/v1/stores');
  assert.deepEqual(stores.body.stores.map(s => `${s.store}|${s.branch}|${s.storeType}|${s.products}`), [
    '7-Eleven|null|convenience|1', 'Mercury Drug|Quezon Ave|pharmacy|1', 'S&R|BGC|membership|1',
    'SM Supermarket|Cebu|supermarket|1', 'SM Supermarket|Makati|supermarket|1']);
  assert.equal(stores.body.meta.count, 5);
  const unknown = await get('/daas/v1/stores?brand=x');
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.code, 'UNKNOWN_FIELD');
  assert.equal((await get('/daas/v1/brands?segment=Toys')).body.code, 'INVALID_SEGMENT');
  const noKey = await fetch(`${base}/daas/v1/brands`);
  assert.equal(noKey.status, 401);
});
