// LOCAL LOAD TESTS ONLY: a stand-in for Supabase Auth's GET /auth/v1/user, so the
// API's sign-in checks work against a local database without a real Supabase project.
// Tokens look like JWTs (the API reads aal/amr/session_id from the payload) and are
// accepted only if they name a user the seed script created:
//   payload.sub = "load-customer-07" or "load-admin"
// Start: node tests/load/local/auth-stub.mjs   (port 54399, or AUTH_STUB_PORT)
import { createServer } from 'node:http';

const PORT = Number(process.env.AUTH_STUB_PORT || 54399);
const uuidFor = sub => {
  const hex = Buffer.from(sub).toString('hex').padEnd(32, '0').slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
};
export const stubUser = sub => ({
  id: uuidFor(sub), email: `${sub}@loadtest.local`, email_confirmed_at: '2026-01-01T00:00:00Z',
  app_metadata: { legacy_uid: sub }, factors: sub === 'load-admin' ? [{ id: uuidFor(`${sub}-f`), status: 'verified' }] : [],
});
export const stubToken = sub => {
  const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'none', typ: 'JWT' })}.${part({ sub, aal: 'aal2', amr: [{ method: 'totp', timestamp: 1767225600 }],
    session_id: uuidFor(`${sub}-session`) })}.stub`;
};

if (import.meta.url === `file://${process.argv[1]}`) {
  createServer((req, res) => {
    const token = String(req.headers.authorization || '').replace(/^Bearer /u, '');
    let sub = null;
    try { sub = JSON.parse(Buffer.from(token.split('.')[1] || '', 'base64url').toString()).sub; } catch { /* invalid */ }
    const known = typeof sub === 'string' && /^load-(customer-\d{2}|admin)$/u.test(sub);
    if (req.url !== '/auth/v1/user' || !known) {
      res.writeHead(401, { 'content-type': 'application/json' }); return res.end('{"msg":"invalid token"}');
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(stubUser(sub)));
  }).listen(PORT, '127.0.0.1', () => console.log(`auth stub on http://127.0.0.1:${PORT}`));
}
