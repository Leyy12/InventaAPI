// Unit tests for the Product Request and Administrative Review Module.
// A Customer submits a product request and an Administrator approves or rejects
// it. The database is an in-memory copy (tests/adviser/r2a/memory-store.mjs), so
// no real records are written.
import { describe, test, expect } from '@jest/globals';

// Jest runs each test file in its own sandbox, but the built-in structuredClone
// creates objects outside it. The product checker only accepts plain objects from
// its own sandbox, so copies made by the in-memory database would be refused.
// Copying through JSON keeps them inside the sandbox (the records are plain data).
globalThis.structuredClone = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
import { createProductSubmissionHandlers } from '../../services/product-submissions.js';
import { validateSubmissionContent } from '../../services/product-submission-contract.js';
import { memoryStore, invoke } from '../adviser/r2a/memory-store.mjs';

const AT = '2026-11-20T01:00:00.000Z';
const CONTENT = {
  name: ' Test Crackers ', brand: 'Brand', segment: 'groceries', category: 'Snacks',
  description: 'Cheese crackers', variants: [{ flavor: 'Cheese', size: '50g', sku: 'abc-123' }],
};

function fixture() {
  const db = memoryStore({
    'users/customer': { role: 'Developer', plan: 'Free', apiRequestLimit: 50, businessSegment: 'Grocery' },
    'users/admin': { role: 'Admin' },
  });
  let serial = 0;
  const handlers = createProductSubmissionHandlers({
    getDb: () => db, now: () => new Date(AT), makeId: () => `request-${++serial}`,
    verifyIdToken: async token => {
      if (!['customer', 'admin'].includes(token)) throw new Error('Invalid token');
      return { uid: token };
    },
  });
  const submit = (overrides = {}) => invoke(handlers.submit, {
    token: 'customer', body: CONTENT, headers: { 'idempotency-key': 'operation-0000000001' }, ...overrides,
  });
  const review = (id, decision, token = 'admin') => invoke(handlers[decision], { token, params: { id } });
  const rows = prefix => Object.entries(db.dump()).filter(([path]) => path.startsWith(prefix));
  return { db, handlers, submit, review, rows };
}

describe('product request submission', () => {
  test('a valid request is saved as "submitted" and is not published yet', async () => {
    const f = fixture();
    const result = await f.submit();
    expect(result.statusCode).toBe(201);
    expect(result.body.status).toBe('submitted');
    const saved = f.db.read(`product_requests/${result.body.id}`);
    expect(saved.userId).toBe('customer');
    expect(saved.content.name).toBe('Test Crackers');
    expect(saved.content.segment).toBe('Grocery');
    expect(f.rows('products/')).toHaveLength(0);
  });
  test('a request without signing in is refused (401)', async () => {
    const f = fixture();
    expect((await f.submit({ token: null })).statusCode).toBe(401);
    expect((await f.submit({ token: 'forged' })).statusCode).toBe(401);
    expect(f.rows('product_requests/')).toHaveLength(0);
  });
  test.each([
    ['missing name', { name: '' }],
    ['missing category', { category: '' }],
    ['unsupported segment', { segment: 'Electronics' }],
    ['name too long', { name: 'x'.repeat(161) }],
    ['more than 50 variants', { variants: Array(51).fill({}) }],
    ['unknown field', { status: 'approved' }],
  ])('an invalid request is refused (400): %s', async (_label, change) => {
    const f = fixture();
    expect((await f.submit({ body: { ...CONTENT, ...change } })).statusCode).toBe(400);
    expect(f.rows('product_requests/')).toHaveLength(0);
  });
  test('a product outside the Customer\'s business segment is refused (403)', async () => {
    const f = fixture();
    expect((await f.submit({ body: { ...CONTENT, segment: 'Pharmacy' } })).statusCode).toBe(403);
  });
  test('sending the same request twice does not create a duplicate', async () => {
    const f = fixture();
    const first = await f.submit();
    const second = await f.submit();
    expect(second.body).toMatchObject({ id: first.body.id, replayed: true });
    expect(f.rows('product_requests/')).toHaveLength(1);
  });
  test('a price sent with a request is dropped, never stored', () => {
    const clean = validateSubmissionContent({ ...CONTENT, variants: [{ size: '50g', price: 25 }] });
    expect(clean.variants).toEqual([{ size: '50g' }]);
  });
});

describe('administrative review', () => {
  test('approving a request publishes it to the product catalog', async () => {
    const f = fixture();
    const { body } = await f.submit();
    const result = await f.review(body.id, 'approve');
    expect(result.statusCode).toBe(200);
    expect(result.body).toMatchObject({ status: 'approved', productId: `submission_${body.id}` });
    expect(f.db.read(`product_requests/${body.id}`).reviewedBy).toBe('admin');
    expect(f.db.read(`products/submission_${body.id}`).name).toBe('Test Crackers');
  });
  test('rejecting a request keeps it unpublished', async () => {
    const f = fixture();
    const { body } = await f.submit();
    const result = await f.review(body.id, 'reject');
    expect(result.statusCode).toBe(200);
    expect(result.body).toMatchObject({ status: 'rejected', productId: null });
    expect(f.rows('products/')).toHaveLength(0);
  });
  test('a Customer cannot approve requests (403)', async () => {
    const f = fixture();
    const { body } = await f.submit();
    expect((await f.review(body.id, 'approve', 'customer')).statusCode).toBe(403);
    expect(f.db.read(`product_requests/${body.id}`).status).toBe('submitted');
  });
  test('a rejected request cannot be approved afterwards (409)', async () => {
    const f = fixture();
    const { body } = await f.submit();
    await f.review(body.id, 'reject');
    expect((await f.review(body.id, 'approve')).statusCode).toBe(409);
    expect(f.rows('products/')).toHaveLength(0);
  });
  test('reviewing a request that does not exist returns 404', async () => {
    const f = fixture();
    expect((await f.review('missing-request', 'approve')).statusCode).toBe(404);
  });
  test('the Administrator list shows submitted requests only', async () => {
    const f = fixture();
    const first = await f.submit();
    await f.submit({ headers: { 'idempotency-key': 'operation-0000000002' } });
    await f.review(first.body.id, 'reject');
    const list = await invoke(f.handlers.list, { token: 'admin' });
    expect(list.statusCode).toBe(200);
    expect(list.body.submissions.map(row => row.status)).toEqual(['submitted']);
  });
});
