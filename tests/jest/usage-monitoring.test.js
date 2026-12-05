// Unit tests for the API Usage Monitoring Module: counting how many products an
// account received this month, the remaining allowance, and the request-history
// records shown to the Customer. Simulated request records and an in-memory
// database are used, so no real usage is recorded.
import { describe, test, expect } from '@jest/globals';
import {
  chargeMonthlyProducts, monthWindow, monthlyUsed, monthlyUsage, paidQuotaPlan,
} from '../../services/paid-monthly-quota.js';
import { historyRecord, recordedTimestamp } from '../../services/api-history.js';
import { memoryStore } from '../adviser/r2a/memory-store.mjs';

// See product-submissions.test.js: keeps database copies inside Jest's sandbox.
globalThis.structuredClone = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

const NOW = new Date('2026-11-20T08:00:00.000Z');
const { window: WINDOW, resetsAt: RESETS } = monthWindow(NOW);
const usageDoc = (db, bucket = 'account') => db.read(`account_paid_monthly_usage/user-1_${WINDOW}_${bucket}`);
const charge = (db, items, extra = {}) => chargeMonthlyProducts(db, {
  userId: 'user-1', plan: 'pro', window: WINDOW, resetsAt: RESETS, items, clock: () => NOW, ...extra,
});
const item = (segment, ...variantKeys) => ({ segment, variantKeys });

describe('monthly usage period', () => {
  test('the month window and reset date are calculated in UTC', () => {
    expect(monthWindow(NOW)).toEqual({ window: '2026-11', resetsAt: '2026-12-01T00:00:00.000Z' });
  });
  test('December resets on January 1 of the next year', () => {
    expect(monthWindow(new Date('2026-12-31T23:59:59Z')).resetsAt).toBe('2027-01-01T00:00:00.000Z');
  });
  test('usage from an earlier month counts as zero', () => {
    expect(monthlyUsed({ window: '2026-10', used: 900 }, '2026-11')).toBe(0);
    expect(monthlyUsed({ window: '2026-11', used: 900 }, '2026-11')).toBe(900);
    expect(monthlyUsed(undefined, '2026-11')).toBe(0);
  });
  test.each([
    [{ window: '2026-11', used: -5 }],
    [{ window: '2026-11', used: 1.5 }],
    [{ window: 'November', used: 3 }],
    [{ window: '2027-01', used: 3 }],
  ])('a corrupted usage record %p is refused (503)', stored => {
    expect(() => monthlyUsed(stored, '2026-11')).toThrow(expect.objectContaining({ status: 503 }));
  });
});

describe('remaining allowance', () => {
  test('Pro remaining = 15,000 minus used', () => {
    expect(monthlyUsage('account', 2500, WINDOW, RESETS, 'pro')).toMatchObject({ used: 2500, limit: 15000, remaining: 12500 });
  });
  test('Pro Max remaining = 20,000 minus used', () => {
    expect(monthlyUsage('account', 2500, WINDOW, RESETS, 'pro_max')).toMatchObject({ limit: 20000, remaining: 17500 });
  });
  test('remaining never goes below zero', () => {
    expect(monthlyUsage('account', 16000, WINDOW, RESETS, 'pro').remaining).toBe(0);
  });
  test('only an active paid subscription is counted against a paid allowance', () => {
    expect(paidQuotaPlan({ activePro: true, plan: 'Pro' })).toBe('pro');
    expect(paidQuotaPlan({ activePro: true, plan: 'Pro Max' })).toBe('pro_max');
    expect(paidQuotaPlan({ activePro: false, plan: 'Pro' })).toBeNull();
    expect(paidQuotaPlan({ activePro: true, plan: 'Free' })).toBeNull();
  });
});

describe('counting request consumption', () => {
  test('each product variant delivered counts as one', async () => {
    const db = memoryStore();
    const result = await charge(db, [item('Grocery', 'a|50g', 'a|100g'), item('Grocery', 'b|1L')]);
    expect(result.granted).toBe(3);
    expect(result.usage).toMatchObject({ used: 3, remaining: 14997 });
    expect(usageDoc(db)).toMatchObject({ used: 3, window: WINDOW });
  });
  test('usage adds up across requests in the same month', async () => {
    const db = memoryStore();
    await charge(db, [item('Grocery', 'a|50g')]);
    await charge(db, [item('Grocery', 'b|50g', 'c|50g')]);
    expect(usageDoc(db).used).toBe(3);
  });
  test('a product the same app already received this month is not counted again', async () => {
    const db = memoryStore();
    await charge(db, [item('Grocery', 'a|50g', 'a|100g')], { consumerId: 'app-1' });
    const again = await charge(db, [item('Grocery', 'a|50g', 'a|100g', 'b|1L')], { consumerId: 'app-1' });
    expect(again).toMatchObject({ granted: 1, repeated: 2 });
    expect(usageDoc(db).used).toBe(3);
  });
  test('delivery stops when the monthly allowance is used up', async () => {
    const db = memoryStore({ [`account_paid_monthly_usage/user-1_${WINDOW}_account`]: { window: WINDOW, used: 14999 } });
    const result = await charge(db, [item('Grocery', 'a|50g', 'a|100g', 'a|200g')]);
    expect(result.granted).toBe(1);
    expect(result.allowed).toEqual([1]);
    expect(usageDoc(db).used).toBe(15000);
  });
  test('Pro Max records how much each segment used', async () => {
    const db = memoryStore();
    const result = await charge(db, [item('Grocery', 'a', 'b'), item('Pharmacy', 'c')], { plan: 'pro_max' });
    expect(result.segments).toEqual([
      { segment: 'Grocery', used: 2 }, { segment: 'Pharmacy', used: 1 }, { segment: 'Hardware', used: 0 },
    ]);
    expect(usageDoc(db, 'Grocery').used).toBe(2);
  });
  test('a response with no products records no usage', async () => {
    const db = memoryStore();
    expect((await charge(db, [])).granted).toBe(0);
    expect(usageDoc(db)).toBeUndefined();
  });
});

describe('request history records', () => {
  const at = new Date('2026-11-20T08:15:00.000Z');
  test('a catalog request is shown with its endpoint, method, status and time', () => {
    expect(historyRecord({
      keyName: 'Store website', timestamp: at, endpoint: '/catalog', method: 'GET', statusCode: 200,
      consumerDomain: 'shop.example.com', newConsumer: true,
    }, 'row-1')).toEqual({
      id: 'row-1', keyName: 'Store website', timestamp: '2026-11-20T08:15:00.000Z', endpoint: '/daas/v1/catalog',
      method: 'GET', statusCode: 200, source: null, domain: 'shop.example.com', ip: null, newApp: true,
    });
  });
  test('a key name that looks like an API key is hidden', () => {
    expect(historyRecord({ keyName: 'daas_v2_abc123', timestamp: at }).keyName).toBeNull();
  });
  test.each([
    ['unknown endpoint', { endpoint: '/admin' }, 'endpoint'],
    ['unsupported method', { method: 'DELETE' }, 'method'],
    ['invalid status code', { statusCode: 999 }, 'statusCode'],
  ])('a record with an %s is shown as unavailable', (_label, data, field) => {
    expect(historyRecord({ timestamp: at, ...data })[field]).toBeNull();
  });
  test('only real stored timestamps are shown; text and numbers are not guessed', () => {
    expect(recordedTimestamp(at)).toBe('2026-11-20T08:15:00.000Z');
    expect(recordedTimestamp({ toDate: () => at })).toBe('2026-11-20T08:15:00.000Z');
    expect(recordedTimestamp('2026-11-20')).toBeNull();
    expect(recordedTimestamp(1700000000000)).toBeNull();
  });
});
