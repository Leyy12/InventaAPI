// LOCAL LOAD TESTS ONLY: fills a local Postgres (never Supabase) with load-test data.
//   SUPABASE_DB_URL=postgres://postgres@localhost:5433/inventa node tests/load/local/seed.mjs
// Creates 50 Pro Max customers (load-customer-00 … 49), each with one API key holding
// 60 products, one admin (load-admin), 300 products in 3 segments, and writes the
// keys and sign-in tokens to tests/load/local/.accounts.json for the k6 scripts.
import { writeFileSync } from 'node:fs';
import pg from 'pg';
import { PostgresDataStore } from '../../../database/postgres-data-store.js';
import { issueCredential } from '../../../services/api-key-security.js';
import { stubUser, stubToken } from './auth-stub.mjs';

const url = process.env.SUPABASE_DB_URL || '';
if (!/@(localhost|127\.0\.0\.1)[:/]/u.test(url)) throw new Error('Refusing to seed: SUPABASE_DB_URL must point at localhost.');

const CUSTOMERS = 50, PRODUCTS = 300, PER_KEY = 60;
const SEGMENTS = ['Grocery', 'Pharmacy', 'Hardware'];
const CATEGORIES = { Grocery: ['Beverages', 'Canned Goods', 'Snacks'], Pharmacy: ['Medicine', 'Vitamins'], Hardware: ['Tools', 'Paint'] };
const db = new PostgresDataStore({ connectionString: url, projectId: 'inventa-loadtest' });
const sql = new pg.Client({ connectionString: url });
await sql.connect();
await sql.query(`alter table auth.users add column if not exists email_confirmed_at timestamptz,
  add column if not exists banned_until timestamptz, add column if not exists deleted_at timestamptz`);

const now = new Date();
const products = Array.from({ length: PRODUCTS }, (_, i) => {
  const segment = SEGMENTS[i % 3];
  const category = CATEGORIES[segment][i % CATEGORIES[segment].length];
  return { id: `load-p${String(i).padStart(3, '0')}`, data: { name: `Load Product ${i}`, segment, category, status: 'active',
    brand: `Brand ${i % 12}`, price: 25 + (i % 40) * 5, stock: 100 + i, createdAt: now.toISOString(),
    variants: [{ sku: `LP${i}-S`, size: 'Small', price: 25 + (i % 40) * 5, stock: 50 }, { sku: `LP${i}-L`, size: 'Large', price: 40 + (i % 40) * 5, stock: 50 }] } };
});
for (const p of products) await db.collection('products').doc(p.id).set(p.data);

const month = now.toISOString().slice(0, 7);
const accounts = [];
const users = [...Array.from({ length: CUSTOMERS }, (_, i) => `load-customer-${String(i).padStart(2, '0')}`), 'load-admin'];
for (const [i, uid] of users.entries()) {
  const user = stubUser(uid);
  await sql.query(`insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data) values ($1, $2, now(), $3)
    on conflict (id) do update set email = excluded.email, raw_app_meta_data = excluded.raw_app_meta_data`, [user.id, user.email, user.app_metadata]);
  const admin = uid === 'load-admin';
  await db.collection('users').doc(uid).set({ uid, email: user.email, role: admin ? 'Admin' : 'Developer', plan: admin ? 'Free' : 'Pro Max',
    apiRequestLimit: null, subscription_status: admin ? 'none' : 'active', businessSegment: 'Grocery', selectedSegment: 'Grocery',
    subscriptionStartedAt: '2026-01-01T00:00:00.000Z', subscriptionExpiresAt: '2099-01-01T00:00:00.000Z', emailVerified: true,
    createdAt: now.toISOString() });
  if (admin) { accounts.push({ uid, token: stubToken(uid), admin: true }); continue; }
  await db.collection('account_request_contracts').doc(uid).set({ version: 1, plans: { pro_max: { version: 1, period: 'utc_daily', limit: null } } });
  // Fresh allowance every seed, so repeated runs don't hit the monthly cap.
  await db.collection('account_paid_monthly_usage').doc(`${uid}_${month}_account`).set({ userId: uid, window: month, bucket: 'account', used: 0 });
  const key = issueCredential();
  const linked = Array.from({ length: PER_KEY }, (_, k) => products[(i * 7 + k) % PRODUCTS].id);
  await db.collection('api_keys').doc(key.id).set({ ...key.stored, userId: uid, status: 'active', name: `Load key ${i}`,
    linkedProductIds: linked, createdAt: now.toISOString() });
  accounts.push({ uid, token: stubToken(uid), apiKey: key.credential, keyId: key.id });
}
writeFileSync(new URL('./.accounts.json', import.meta.url), JSON.stringify(accounts, null, 1));
console.log(`seeded ${PRODUCTS} products, ${CUSTOMERS} customers, 1 admin → tests/load/local/.accounts.json`);
await sql.end(); await db.close?.();
process.exit(0);
