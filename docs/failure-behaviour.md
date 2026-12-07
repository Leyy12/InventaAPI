# What happens when something fails

How the API behaves when a dependency is slow or down, or when traffic is more than
it can handle. Each line says what the caller sees and what is left in the database.

## Timeouts

| Dependency | Limit | What the caller gets |
|---|---|---|
| Database: waiting for a free connection | 10 s (3 connections per server instance) | `500`/`503`, the request ends; nothing written |
| Database: one statement in a transaction | 15 s (30 s for a transaction left idle) | `500`/`503`; the transaction is rolled back |
| Database: any query (app-side limit) | 20 s | `500`/`503`; the connection is discarded, not reused |
| Supabase Auth (checking a sign-in) | 15 s | `403` "Invalid or expired session. Please sign in again." |
| PayMongo (creating a checkout) | 4 s per call, 12 s in total | `503`; the order is kept and checked with PayMongo again on the next try (a timeout is never taken to mean "not paid") |
| Supabase Storage (product images) | 20 s | An error; the upload can be tried again |
| Email (notifications and alerts) | 15 s | The action still succeeds; the email is skipped and logged (the bell notification is still saved) |

The database limits are set in `functions/postgres-data-store.mjs`, with tests in
`tests/supabase/postgres-data-store.test.mjs`. They are set inside each transaction
(`SET LOCAL`), not as connection startup settings, because production connects
through Supabase's pooler (Supavisor), which does not reliably pass those settings on. Before December 2026 there was no limit,
and a request could wait until the platform killed it.

## Retries

- **Database transactions** run at `SERIALIZABLE` isolation. When two requests change
  the same rows at the same moment, the one that loses is retried up to 5 times with a
  growing random wait (40, 80, 160, 320 ms). After that the caller gets an error and
  nothing is written. This covers usage counters, monthly allowances, stock and API keys.
- **Payment webhooks** are safe to deliver again: an event that was already processed
  is answered `200 { duplicate: true }` and changes nothing. A webhook without a valid
  signature, or one more than 5 minutes old, is refused with `403` before any database
  write. PayMongo retries failed deliveries.
- **The API does not retry PayMongo, Auth or email calls itself.** The caller sees the
  error and can try again. Nothing is half-done, because these calls happen before
  the database write or outside it.
- **Clients** should retry `429` after the `Retry-After` header, and `503` after a
  few seconds. They should not retry `4xx` errors other than `429`.

## No partial writes

Every change that touches more than one record (charging an allowance, generating a
key, adding products to a key, processing a payment, approving a submission) runs in
one transaction. Either all of it is saved or none of it is. The boundary tests in
`tests/supabase/limits.test.mjs` show that an allowance never goes past its limit, even
when two pages are charged at the same time.

Usage counting (`api_usage_daily`) and audit logs are written after the response, on
a best-effort basis. If they fail, the request has still succeeded, and the error is
logged.

## Too much traffic

- Above 60 requests a minute per IP on `/daas`, or 300 on `/api`: `429` with
  `Retry-After` (see `docs/limits.md`).
- Above that, each server instance queues requests for one of its 3 database
  connections. Vercel starts more instances as traffic grows. A request that can't
  get a connection within 10 s fails with a `5xx` instead of hanging.
- The stress and spike results in `docs/TEST-RESULTS.txt` (section 2) show where a
  single instance starts to slow down.

## Error format

Every error is JSON with `success: false`, `code` (a stable code), `message` (a
sentence for people) and `error` (kept for older clients). Some add details, such as
`quota` on `429`. Unexpected server errors return `500` with
"An internal server error occurred. Transaction halted for data safety.", and the
details go to the server log only. Malformed JSON is `400 INVALID_JSON`, not a `500`.
See [api-accuracy.md](api-accuracy.md).
