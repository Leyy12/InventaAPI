// Unit tests for the Subscription Management Module: which access an account gets
// on the Free Trial, Pro and Pro Max plans, and what happens when a subscription
// or trial expires. Only simulated accounts are used.
import { describe, test, expect, beforeAll } from '@jest/globals';
import { evaluateEntitlement, accountBlocked, renewalPeriod } from '../../functions/subscription-lifecycle.mjs';

const NOW = new Date('2026-11-20T08:00:00.000Z');
const DAY = 86400000;
const iso = ms => new Date(ms).toISOString();

const trialAccount = startedDaysAgo => ({
  plan: 'Free', hasUsedFreeTrial: true, trialVersion: 1,
  trialStartedAt: iso(NOW.getTime() - startedDaysAgo * DAY),
  trialExpiresAt: iso(NOW.getTime() - startedDaysAgo * DAY + 7 * DAY),
});
const paidAccount = (plan, expiresInDays, status = 'active') => ({
  plan, subscription_status: status,
  subscriptionStartedAt: iso(NOW.getTime() - 5 * DAY),
  subscriptionExpiresAt: iso(NOW.getTime() + expiresInDays * DAY),
  ...(plan === 'Pro Max' ? { apiRequestLimit: null } : {}),
});

beforeAll(() => { delete process.env.PLANS_DISABLED; });

describe('Free Trial', () => {
  test('an active 7-day trial gets Free Trial access', () => {
    expect(evaluateEntitlement(trialAccount(2), NOW)).toMatchObject({ plan: 'Free Trial', status: 'trial', activeTrial: true, activePro: false });
  });
  test('an expired trial must upgrade and loses access', () => {
    expect(evaluateEntitlement(trialAccount(8), NOW)).toMatchObject({ plan: 'Upgrade Required', upgradeRequired: true, limit: 0, expired: true });
  });
  test('a Free account that never started its trial has no access yet', () => {
    expect(evaluateEntitlement({ plan: 'Free' }, NOW)).toMatchObject({ upgradeRequired: true, limit: 0 });
  });
  test('a trial that is not exactly 7 days long is refused as invalid (503)', () => {
    const account = { ...trialAccount(2), trialExpiresAt: iso(NOW.getTime() + 30 * DAY) };
    expect(() => evaluateEntitlement(account, NOW)).toThrow(expect.objectContaining({ status: 503 }));
  });
});

describe('Pro and Pro Max', () => {
  test('an active Pro subscription gets Pro access', () => {
    expect(evaluateEntitlement(paidAccount('Pro', 10), NOW)).toMatchObject({ plan: 'Pro', level: 1, activePro: true, expired: false });
  });
  test('an active Pro Max subscription gets the highest access level', () => {
    expect(evaluateEntitlement(paidAccount('Pro Max', 10), NOW)).toMatchObject({ plan: 'Pro Max', level: 2, activePro: true });
  });
  test('Pro is limited to 500 requests while Pro Max has no request limit', () => {
    expect(evaluateEntitlement(paidAccount('Pro', 10), NOW).limit).toBe(500);
    expect(evaluateEntitlement(paidAccount('Pro Max', 10), NOW).limit).toBeNull();
  });
  test('an expired Pro subscription loses paid access', () => {
    expect(evaluateEntitlement(paidAccount('Pro', -1), NOW)).toMatchObject({ upgradeRequired: true, activePro: false, expired: true, limit: 0 });
  });
  test('an expired Pro Max subscription loses paid access', () => {
    expect(evaluateEntitlement(paidAccount('Pro Max', -1), NOW)).toMatchObject({ upgradeRequired: true, activePro: false, expired: true });
  });
  test('a subscription expires at the exact expiry time', () => {
    const account = { ...paidAccount('Pro', 0), subscriptionExpiresAt: NOW.toISOString() };
    expect(evaluateEntitlement(account, NOW).activePro).toBe(false);
  });
  test('an unpaid (not active) subscription gets no paid access', () => {
    expect(evaluateEntitlement(paidAccount('Pro', 10, 'pending'), NOW)).toMatchObject({ activePro: false, upgradeRequired: true });
  });
  test('a paid plan with no expiry date is refused instead of granted (503)', () => {
    const { subscriptionExpiresAt: _missing, ...account } = paidAccount('Pro', 10);
    expect(() => evaluateEntitlement(account, NOW)).toThrow(expect.objectContaining({ status: 503 }));
  });
  test('renewing an active subscription adds 30 days after the current end date', () => {
    const account = paidAccount('Pro', 10);
    expect(renewalPeriod(account, NOW)).toEqual({
      start: account.subscriptionExpiresAt, end: iso(Date.parse(account.subscriptionExpiresAt) + 30 * DAY),
    });
  });
});

describe('blocked accounts', () => {
  test.each([
    ['disabled', { disabled: true }],
    ['deleted', { deleted: true }],
    ['deletion requested', { deletionRequested: true }],
  ])('a %s account gets no access (403)', (_label, change) => {
    const account = { ...paidAccount('Pro', 10), ...change };
    expect(accountBlocked(account)).toBe(true);
    expect(() => evaluateEntitlement(account, NOW)).toThrow(expect.objectContaining({ status: 403 }));
  });
  test('a normal account is not blocked', () => {
    expect(accountBlocked(paidAccount('Pro', 10))).toBe(false);
  });
});
