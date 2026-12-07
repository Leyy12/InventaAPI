// Admin accounts that sign in on the Customer site are sent to the Admin app, even
// when it is served on the same domain under /admin and before two-factor is set up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const form = readFileSync(new URL('../../dashboard/src/components/auth/LoginForm.tsx', import.meta.url), 'utf8');
const layout = readFileSync(new URL('../../dashboard/src/components/layout/LayoutWrapper.tsx', import.meta.url), 'utf8');

test('an admin without two-factor set up is sent to the Admin app, not shown a login error', () => {
  assert.match(form, /cause instanceof DataError && \['mfa-enrollment-required', 'mfa-required'\]\.includes\(cause\.code\)\) \{\s*openAdminApp\(\);/);
  assert.match(form, /if \(role === "admin"\) \{\s*openAdminApp\(\);/);
});

test('an Admin app on the same domain (/admin) is a valid destination', () => {
  for (const source of [form, layout]) assert.doesNotMatch(source, /origin !== window\.location\.origin/);
  assert.match(form, /adminUrl !== `\$\{window\.location\.origin\}\$\{window\.location\.pathname\}`/);
});

test('Admin login: no "access unavailable" banner while the sign-in code is still being asked for', () => {
  const provider = readFileSync(new URL('../../admin-panel/src/lib/supabase/admin-auth-context.tsx', import.meta.url), 'utf8');
  const wrapper = readFileSync(new URL('../../admin-panel/src/components/layout/AdminLayoutWrapper.tsx', import.meta.url), 'utf8');
  assert.match(provider, /setMfaPending\(error instanceof DataError && \(error\.code === 'mfa-enrollment-required' \|\| error\.code === 'mfa-required'\)\)/);
  assert.match(wrapper, /authStatus === 'denied' && !mfaPending/);
  assert.doesNotMatch(wrapper, /Admin access is unavailable/);
});
