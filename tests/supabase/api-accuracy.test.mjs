// API accuracy: the real app (server.js) against a real Postgres with a known catalog.
// Checks that what the Product API returns matches what is stored, field by field;
// that each key only sees its own products (and a Pro account only its segment);
// that repeated reads return identical data; that concurrent writes lose nothing;
// and that every response uses the same format. Prints an accuracy % at the end.
// Needs TEST_DATABASE_URL (a database with supabase/migrations applied); skipped otherwise.
//   TEST_DATABASE_URL=postgres://postgres@localhost:5433/inventa_test node --test tests/supabase/api-accuracy.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';

const url = process.env.TEST_DATABASE_URL;
const skip = url ? false : 'TEST_DATABASE_URL not set';

const SEGMENTS = ['Grocery', 'Pharmacy', 'Hardware'];
const CATEGORY = { Grocery: 'Snacks', Pharmacy: 'Vitamins', Hardware: 'Tools' };
const PRICE_FIELDS = ['price', 'srp', 'cost', 'unitPrice', 'unit_price'];
const month = new Date().toISOString().slice(0, 7);

// 30 visible products (10 per segment), 2 hidden ones, each with 1–3 variants.
const products = Array.from({ length: 30 }, (_, i) => {
  const segment = SEGMENTS[i % 3];
  const variants = Array.from({ length: 1 + (i % 3) }, (_, v) => ({
    sku: `ACC-${i}-${v}`, size: ['Small', 'Medium', 'Large'][v], flavor: v === 1 ? 'Original' : undefined,
    price: 10 + i + v, stock: 7 * i + v,
  })).map(v => JSON.parse(JSON.stringify(v)));
  return { id: `acc-p${String(i).padStart(2, '0')}`, data: { name: `Accuracy Product ${i}`, segment, category: CATEGORY[segment],
    description: `Description ${i}`, tags: [`tag${i % 4}`], status: 'active', price: 10 + i, stock: 7 * i, variants,
    brand: `Brand ${i % 5}`, stores: i % 4 === 3 ? [] : [{ store: `Store ${i % 3}`, branch: `Branch ${i % 2}`, storeType: ['supermarket', 'pharmacy', 'hardware'][i % 3], stock: 3 * i },
      ...(i % 2 ? [{ store: 'S&R', location: 'Taguig', storeType: 'membership', stock: i }] : [])] } };
});
const hidden = [
  { id: 'acc-archived', data: { ...products[0].data, name: 'Archived', status: 'archived' } },
  { id: 'acc-draft', data: { ...products[1].data, name: 'Draft', status: 'draft' } },
];
const stored = Object.fromEntries([...products, ...hidden].map(p => [p.id, p.data]));

// Accounts: a Pro Max key over every segment (plus the hidden products, which must
// never appear), a second Pro Max key with other products, and a Free Trial account
// (the only plan limited to one segment) set to Grocery whose key also links
// Pharmacy and Hardware products.
const KEYS = {
  maxA: { uid: 'acc-max-a', plan: 'Pro Max', segment: 'Grocery', ids: [...products.slice(0, 18).map(p => p.id), 'acc-archived', 'acc-draft', 'acc-missing'] },
  maxB: { uid: 'acc-max-b', plan: 'Pro Max', segment: 'Grocery', ids: products.slice(18).map(p => p.id),
    // Only the Medium variant of acc-p20 (flavor|size identifies a variant).
    selections: { 'acc-p20': ['Original|Medium'] } },
  trialGrocery: { uid: 'acc-trial', plan: 'Free', segment: 'Grocery', ids: products.slice(0, 12).map(p => p.id) },
};

const tally = { checks: 0, passed: 0, failures: [] };
function check(name, ok, detail = '') {
  tally.checks += 1;
  if (ok) tally.passed += 1; else tally.failures.push(`${name}${detail ? `: ${detail}` : ''}`);
  return ok;
}
// Key order is not data (Postgres jsonb stores keys in its own order); array order is.
const canonical = value => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])])) : value;
const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

let base, server, db, sql;
test.before(async () => {
  if (!url) return;
  Object.assign(process.env, {
    SUPABASE_DB_URL: url, PORT: '0', SUPABASE_URL: 'http://127.0.0.1:9', SUPABASE_PUBLISHABLE_KEY: 'test', SUPABASE_SECRET_KEY: 'test',
    PAYMONGO_MODE: 'test', PAYMONGO_SECRET_KEY: 'sk_test_accuracy', PAYMONGO_WEBHOOK_SECRET: 'whsk_accuracy',
    PAYMENT_CHECKOUT_INITIATION_HOLD: 'true', DATA_PROJECT_ID: 'inventaapi-staging',
  });
  const { getDataStore } = await import('../../database/data-store.js');
  const { issueCredential } = await import('../../services/api-key-security.js');
  const { default: pg } = await import('pg');
  const { createFreeTrialHandlers } = await import('../../services/free-trial.js');
  const { invoke } = await import('../adviser/r2a/memory-store.mjs');
  db = getDataStore();
  sql = new pg.Client({ connectionString: url });
  await sql.connect();
  // Start from empty tables each run (a trial can only start once per account).
  await sql.query(`truncate public.products, public.users, public.api_keys, public.account_request_contracts,
    public.account_paid_monthly_usage, public.account_paid_monthly_delivered, public.account_trial_usage, public.account_api_usage,
    public.api_key_consumers, public.api_telemetry, public.api_usage_daily, public.audit_logs, public.notifications,
    public.security_events, public.security_state`);
  for (const [id, data] of Object.entries(stored)) await db.collection('products').doc(id).set(data);
  for (const key of Object.values(KEYS)) {
    const trial = key.plan === 'Free';
    await db.collection('users').doc(key.uid).set({ uid: key.uid, email: `${key.uid}@accuracy.test`, role: 'Developer', plan: key.plan,
      apiRequestLimit: null, businessSegment: key.segment, selectedSegment: key.segment,
      subscription_status: trial ? 'none' : 'active', emailVerified: true,
      ...(trial ? {} : { subscriptionStartedAt: '2026-01-01T00:00:00.000Z', subscriptionExpiresAt: '2099-01-01T00:00:00.000Z' }) });
    if (!trial) await db.collection('account_request_contracts').doc(key.uid).set({ version: 1, plans: { pro_max: { version: 1, period: 'utc_daily', limit: null } } });
    const issued = issueCredential();
    await db.collection('api_keys').doc(issued.id).set({ ...issued.stored, userId: key.uid, status: 'active', name: `Accuracy ${key.uid}`,
      linkedProductIds: key.ids, ...(key.selections ? { linkedVariantSelections: key.selections } : {}) });
    key.credential = issued.credential;
    key.keyId = issued.id;
  }
  // Start the trial the way the dashboard does, through the real handler.
  const trials = createFreeTrialHandlers({ getDb: () => db, verifyIdToken: async () => ({ uid: KEYS.trialGrocery.uid }) });
  const started = await invoke(trials.session, { token: 'accuracy' });
  assert.equal(started.statusCode, 200, JSON.stringify(started.body));
  const { default: app } = await import('../../server.js');
  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  if (!url) return;
  server?.close();
  await sql?.end();
  await db?.terminate?.();
  const pct = tally.checks ? (100 * tally.passed / tally.checks).toFixed(2) : '0.00';
  console.log(`\nAPI accuracy: ${tally.passed}/${tally.checks} checks passed (${pct}%)`);
  for (const failure of tally.failures.slice(0, 20)) console.log(`  ✗ ${failure}`);
});

// Each call uses its own app (Origin) unless told otherwise, and a unique query
// parameter so the 2-second repeat guard never answers in place of the database.
let seq = 0;
async function catalog(key, query = '', { origin = 'https://shop.accuracy.test' } = {}) {
  const response = await fetch(`${base}/daas/v1/catalog?r=${seq += 1}${query}`, { headers: { 'x-api-key': key.credential, origin } });
  return { status: response.status, body: await response.json(), reused: response.headers.get('x-inventa-repeat') };
}

// What the API should send for a stored product, built from the stored row only.
function expected(id, selection = null) {
  const data = stored[id];
  const pick = variant => !selection || selection.includes(`${variant.flavor || ''}|${variant.size || ''}`);
  const variants = data.variants.filter(pick).map(variant => Object.fromEntries(Object.entries(variant).filter(([k]) => !PRICE_FIELDS.includes(k))));
  return { id, name: data.name, brand: data.brand, stores: data.stores, segment: data.segment, category: data.category, description: data.description, tags: data.tags,
    sku: variants[0]?.sku ?? null, size: variants[0]?.size ?? null, variants };
}
function compareProduct(product, want) {
  let ok = true;
  for (const field of ['id', 'name', 'brand', 'stores', 'segment', 'category', 'description', 'tags', 'sku', 'size', 'variants']) {
    ok = check(`${want.id}.${field}`, same(product[field], want[field]), `got ${JSON.stringify(product[field])}, stored ${JSON.stringify(want[field])}`) && ok;
  }
  const leaked = PRICE_FIELDS.filter(f => f in product || product.variants?.some(v => f in v));
  return check(`${want.id} has no prices`, leaked.length === 0, leaked.join(', ')) && ok;
}

test('every product returned matches the stored row, field by field', { skip }, async () => {
  const mark = tally.failures.length;
  for (const name of ['maxA', 'maxB']) {
    const key = KEYS[name];
    const { status, body } = await catalog(key);
    assert.equal(status, 200);
    for (const product of body.products) compareProduct(product, expected(product.id, key.selections?.[product.id] ?? null));
  }
  assert.deepEqual(tally.failures.slice(mark), []);
});

test('each key gets exactly its own visible products, nothing more or less', { skip }, async () => {
  const mark = tally.failures.length;
  const visible = id => stored[id] && stored[id].status === 'active';
  for (const name of ['maxA', 'maxB']) {
    const key = KEYS[name];
    const { body } = await catalog(key);
    const got = body.products.map(p => p.id).sort();
    const want = key.ids.filter(visible).sort();
    check(`${name} product set`, same(got, want), `got ${got.length}, expected ${want.length}`);
    check(`${name} meta.total`, body.meta.total === want.length, `meta.total ${body.meta.total}`);
    check(`${name} meta.count`, body.meta.count === body.products.length);
  }
  const { body } = await catalog(KEYS.maxA);
  check('hidden and missing products never sent', !body.products.some(p => ['acc-archived', 'acc-draft', 'acc-missing'].includes(p.id)));
  const other = new Set(KEYS.maxB.ids);
  check('key A never sees key B products', !body.products.some(p => other.has(p.id)));
  assert.deepEqual(tally.failures.slice(mark), []);
});

test('a Free Trial account only gets its own segment; ?segment= filters a Pro Max key', { skip }, async () => {
  const mark = tally.failures.length;
  const trial = await catalog(KEYS.trialGrocery);
  check('Trial account sees products', trial.status === 200 && trial.body.products?.length > 0, `status ${trial.status} ${JSON.stringify(trial.body).slice(0, 300)}`);
  check('Trial account only Grocery', trial.body.products.every(p => p.segment === 'Grocery'),
    trial.body.products.filter(p => p.segment !== 'Grocery').map(p => p.id).join(', '));
  const wantTrial = KEYS.trialGrocery.ids.filter(id => stored[id].segment === 'Grocery').sort();
  check('Trial account Grocery set', same(trial.body.products.map(p => p.id).sort(), wantTrial));
  for (const segment of SEGMENTS) {
    const { body } = await catalog(KEYS.maxA, `&segment=${segment.toLowerCase()}`);
    const want = KEYS.maxA.ids.filter(id => stored[id]?.status === 'active' && stored[id].segment === segment).sort();
    check(`?segment=${segment}`, same(body.products.map(p => p.id).sort(), want), `got ${body.products.length}, expected ${want.length}`);
  }
  assert.deepEqual(tally.failures.slice(mark), []);
});

test('repeated reads return identical data, in the same order', { skip }, async () => {
  const mark = tally.failures.length;
  for (const name of ['maxA', 'maxB']) {
    const reads = [];
    for (let i = 0; i < 5; i += 1) reads.push((await catalog(KEYS[name])).body);
    for (const read of reads.slice(1)) {
      check(`${name} repeat products`, same(read.products, reads[0].products));
      check(`${name} repeat total`, read.meta.total === reads[0].meta.total);
    }
  }
  // Pages: walking the pages gives every product exactly once; past the end is empty.
  const pages = [];
  for (let page = 1; page <= 4; page += 1) pages.push((await catalog(KEYS.maxA, `&perPage=7&page=${page}`)).body);
  const walked = pages.flatMap(p => p.products.map(x => x.id));
  const full = (await catalog(KEYS.maxA)).body.products.map(p => p.id);
  check('pages cover the catalog once, in order', same(walked, full), `${walked.length} vs ${full.length}`);
  check('page past the end is empty', pages[3].products.length === 0 && pages[3].meta.pagination?.hasNextPage === false);
  assert.deepEqual(tally.failures.slice(mark), []);
});

test('concurrent reads: allowance and request counts lose no updates', { skip }, async () => {
  const mark = tally.failures.length;
  const key = KEYS.maxB;
  const before = (await db.collection('account_paid_monthly_usage').doc(`${key.uid}_${month}_account`).get()).data()?.used ?? 0;
  // 8 new apps at once: each app is charged for every variant it receives for the first time.
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => catalog(key, '', { origin: `https://app${i}.accuracy.test` })));
  check('concurrent reads all succeed', results.every(r => r.status === 200), results.map(r => r.status).join(','));
  const variants = results[0].body.products.reduce((sum, p) => sum + Math.max(1, p.variants.length), 0);
  const after = (await db.collection('account_paid_monthly_usage').doc(`${key.uid}_${month}_account`).get()).data()?.used ?? 0;
  check('allowance charged exactly once per app per variant', after - before === 8 * variants, `charged ${after - before}, expected ${8 * variants}`);
  const counted = results.map(r => r.body.meta.requestsUsed).sort((a, b) => a - b);
  check('each request counted once (no two saw the same count)', new Set(counted).size === counted.length, counted.join(','));
  assert.deepEqual(tally.failures.slice(mark), []);
});

test('concurrent writes to one record lose no updates', { skip }, async () => {
  const mark = tally.failures.length;
  const ref = db.collection('products').doc('acc-p05');
  const start = (await ref.get()).data().stock;
  await Promise.all(Array.from({ length: 12 }, () => db.runTransaction(async tx => {
    const doc = await tx.get(ref);
    tx.update(ref, { stock: doc.data().stock - 1 });
  })));
  const end = (await ref.get()).data().stock;
  check('12 concurrent stock changes all applied', end === start - 12, `stock ${start} → ${end}`);
  await ref.update({ stock: start });
  assert.deepEqual(tally.failures.slice(mark), []);
});

test('every response uses the same format and the right status code', { skip }, async () => {
  const mark = tally.failures.length;
  const cases = [
    ['catalog ok', () => fetch(`${base}/daas/v1/catalog?r=fmt`, { headers: { 'x-api-key': KEYS.maxA.credential } }), 200],
    ['missing key', () => fetch(`${base}/daas/v1/catalog`), 401],
    ['wrong key', () => fetch(`${base}/daas/v1/catalog`, { headers: { 'x-api-key': 'inv_live_notarealkey' } }), 401],
    ['bad page', () => fetch(`${base}/daas/v1/catalog?page=abc`, { headers: { 'x-api-key': KEYS.maxA.credential } }), 400],
    ['bad segment', () => fetch(`${base}/daas/v1/catalog?segment=Toys`, { headers: { 'x-api-key': KEYS.maxA.credential } }), 400],
    ['unknown path', () => fetch(`${base}/api/v1/nope`), 404],
    ['unknown daas path', () => fetch(`${base}/daas/v1/nope`), 404],
    ['notifications signed out', () => fetch(`${base}/api/v1/notifications`), 401],
    ['malformed json', () => fetch(`${base}/api/v1/contact`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{bad' }), 400],
    ['unknown field', () => fetch(`${base}/api/v1/contact`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fullName: 'A', email: 'a@accuracy.test', message: 'Hello there', extra: 1 }) }), 400],
    ['health', () => fetch(`${base}/daas/v1/health`), 200],
  ];
  for (const [name, call, status] of cases) {
    const response = await call();
    const body = await response.json().catch(() => null);
    check(`${name} status`, response.status === status, `got ${response.status}, expected ${status}`);
    check(`${name} is JSON`, body !== null);
    if (!body) continue;
    if (status < 400) check(`${name} success:true`, body.success === true);
    else {
      check(`${name} error shape`, body.success === false && typeof body.code === 'string' && body.code !== ''
        && typeof body.message === 'string' && body.message !== '' && body.error !== undefined, JSON.stringify(body).slice(0, 160));
      check(`${name} no stack or internals`, !/at \w+ \(|node_modules|Expected property name/u.test(JSON.stringify(body)));
    }
  }
  assert.deepEqual(tally.failures.slice(mark), []);
});
