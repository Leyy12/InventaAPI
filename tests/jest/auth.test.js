// Unit tests for the Login and Authentication Module.
// The sign-in check (verifyAuthToken) and the role check (requireAdmin) are tested
// with valid and invalid credentials. Supabase Auth and the database are replaced
// by small fakes, so no network or real accounts are used.
import { describe, test, expect, jest, beforeEach } from '@jest/globals';

const VALID_TOKENS = {
  'customer-token': { uid: 'customer-1', email: 'customer@example.com' },
  'admin-token': { uid: 'admin-1', email: 'admin@example.com' },
};
const PROFILES = {
  'customer-1': { role: 'Developer' },
  'admin-1': { role: 'Admin' },
};
let profileStoreFails = false;

jest.unstable_mockModule('../../services/supabase-auth.js', () => ({
  getAuth: () => ({
    verifyIdToken: async token => {
      if (!VALID_TOKENS[token]) throw Object.assign(new Error('Invalid or expired session.'), { code: 'auth/id-token-revoked' });
      return VALID_TOKENS[token];
    },
  }),
}));
jest.unstable_mockModule('../../database/data-store.js', () => ({
  getDataStore: () => ({
    collection: () => ({
      doc: uid => ({
        get: async () => {
          if (profileStoreFails) throw new Error('database unavailable');
          return { exists: Boolean(PROFILES[uid]), data: () => PROFILES[uid] };
        },
      }),
    }),
  }),
}));

const { verifyAuthToken, requireAdmin } = await import('../../middleware/auth.js');

function fakeResponse() {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; return this; },
  };
}
async function run(middleware, req) {
  const res = fakeResponse();
  const next = jest.fn();
  await middleware(req, res, next);
  return { res, next };
}

beforeEach(() => {
  profileStoreFails = false;
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

describe('sign-in token check (verifyAuthToken)', () => {
  test('accepts a valid customer token and identifies the user', async () => {
    const req = { headers: { authorization: 'Bearer customer-token' } };
    const { res, next } = await run(verifyAuthToken, req);
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.statusCode).toBe(200);
    expect(req.authUser.uid).toBe('customer-1');
  });
  test('accepts a valid admin token', async () => {
    const req = { headers: { authorization: 'Bearer admin-token' } };
    const { next } = await run(verifyAuthToken, req);
    expect(next).toHaveBeenCalledTimes(1);
    expect(req.authUser.uid).toBe('admin-1');
  });
  test('rejects a request with no token (401)', async () => {
    const { res, next } = await run(verifyAuthToken, { headers: {} });
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });
  test('rejects an empty Bearer header (401)', async () => {
    const { res, next } = await run(verifyAuthToken, { headers: { authorization: 'Bearer ' } });
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });
  test.each(['wrong-token', 'expired-token', 'Bearer'])('rejects an invalid or expired token %p (403)', async token => {
    const { res, next } = await run(verifyAuthToken, { headers: { authorization: `Bearer ${token}` } });
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
  });
});

describe('role-based access (requireAdmin)', () => {
  test('lets an Administrator through', async () => {
    const { res, next } = await run(requireAdmin, { authUser: { uid: 'admin-1' } });
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.statusCode).toBe(200);
  });
  test('blocks a Customer from Administrator pages (403)', async () => {
    const { res, next } = await run(requireAdmin, { authUser: { uid: 'customer-1' } });
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
  });
  test('blocks a signed-in user with no profile (403)', async () => {
    const { res, next } = await run(requireAdmin, { authUser: { uid: 'unknown-user' } });
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
  });
  test('blocks a request that was never signed in (401)', async () => {
    const { res, next } = await run(requireAdmin, {});
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });
  test('fails closed when the profile cannot be read (500)', async () => {
    profileStoreFails = true;
    const { res, next } = await run(requireAdmin, { authUser: { uid: 'admin-1' } });
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(500);
  });
});
