// Unit tests for the Login and Authentication Module: checking a sign-in session
// with Supabase Auth. Supabase's answer is simulated, so no network or real
// accounts are used.
import { describe, test, expect, jest } from '@jest/globals';
import { createSupabaseAuth } from '../../services/supabase-auth.js';

describe('Supabase session verification (createSupabaseAuth)', () => {
  function auth(responder) {
    return createSupabaseAuth({
      url: 'https://project.supabase.invalid', publishableKey: 'publishable', secretKey: 'secret',
      query: async () => ({ rows: [] }),
      request: async (_url, init) => {
        const { status, body } = responder(init);
        return { status, text: async () => JSON.stringify(body) };
      },
    });
  }
  test('a valid session returns the account identity', async () => {
    const verify = auth(() => ({ status: 200, body: { id: 'supabase-1', email: 'user@example.com', email_confirmed_at: '2026-01-01' } }));
    const claims = await verify.verifyIdToken('valid-session');
    expect(claims.uid).toBe('supabase-1');
    expect(claims.email_verified).toBe(true);
  });
  test('an account carried over from the old system keeps its old ID', async () => {
    const verify = auth(() => ({ status: 200, body: { id: 'supabase-2', email: 'old@example.com', app_metadata: { legacy_uid: 'legacy-7' } } }));
    expect((await verify.verifyIdToken('valid-session')).uid).toBe('legacy-7');
  });
  test('an expired or signed-out session is rejected', async () => {
    const verify = auth(() => ({ status: 401, body: { msg: 'invalid JWT' } }));
    await expect(verify.verifyIdToken('expired-session')).rejects.toMatchObject({ code: 'auth/id-token-revoked' });
  });
  test('a disabled account is rejected', async () => {
    const verify = auth(() => ({ status: 200, body: { id: 'supabase-3', banned_until: '2999-01-01T00:00:00Z' } }));
    await expect(verify.verifyIdToken('valid-session')).rejects.toMatchObject({ code: 'auth/user-disabled' });
  });
  test.each([
    ['missing', undefined], ['empty', ''], ['too long (9,000 characters)', 'x'.repeat(9000)],
  ])('a %s token is rejected without calling Supabase', async (_label, token) => {
    const responder = jest.fn(() => ({ status: 200, body: { id: 'never' } }));
    await expect(auth(responder).verifyIdToken(token)).rejects.toMatchObject({ code: 'auth/argument-error' });
    expect(responder).not.toHaveBeenCalled();
  });
  test('the session key, not the secret key, is sent to Supabase', async () => {
    let headers;
    const verify = auth(init => { headers = init.headers; return { status: 200, body: { id: 'supabase-4' } }; });
    await verify.verifyIdToken('valid-session');
    expect(headers.apikey).toBe('publishable');
    expect(headers.Authorization).toBe('Bearer valid-session');
  });
});
