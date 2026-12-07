# Limits

All limits are defined in one file, `functions/system-limits.mjs`. The code that
enforces a limit imports its number from there, and the same numbers are shown on
the pricing section of the landing page, in the API docs (`/docs#limits`), on
**Plan & Billing** in the dashboard, and returned as JSON by `GET /api/v1/limits`
(public, no key needed, cached for 5 minutes). Change a number in that file and
every place follows.

## Plans

| | Free Trial | Pro | Pro Max | Pay as you go |
|---|---|---|---|---|
| Length | 7 days | Monthly | Monthly | No expiry (prepaid) |
| API keys | 1 | 1 | 1 (covers 3 segments) | 1 (covers 3 segments) |
| Products on the key | Up to 50 | Up to 7,500 | Up to 15,000 | Up to 15,000 |
| Products delivered per month | No allowance used | 15,000 | 20,000, shared by Grocery, Pharmacy and Hardware | What the balance pays for, ₱50 per 1,000 (optional monthly cap) |

Pay as you go answers `402` when the balance is empty and `429` when its monthly
spending cap is reached. See [pay-as-you-go.md](pay-as-you-go.md).

Each product variant a catalog response sends counts as one. Monthly allowances
reset on the 1st of the month (UTC). When fewer products are left than a page
needs, only what fits is sent. After that, calls get `429` until the reset.

Pro's daily request default of 500 (`DEFAULT_REQUEST_LIMITS`) only applies to
older daily contracts and to a Trial that an admin has given a finite request
allowance. Active Pro and Pro Max accounts are metered by monthly products.

## Every plan

| Limit | Value | Where it's enforced |
|---|---|---|
| Product API (`/daas`) | 60 requests per minute per IP | `server.js` (`DAAS_IP_LIMIT`) |
| Dashboard API (`/api`) | 300 requests per minute per IP (800 for product images) | `server.js` (`APP_IP_LIMIT`) |
| Repeated request | Same GET from the same key within 2 s reuses the first answer, not counted | `routes/daas.js` |
| Request body | 10 MB (1 MB for payment webhooks) | `server.js` |
| Verification / reset emails | 10 per 15 min per IP | `routes/auth.js` |
| Recovery-code attempts | 20 per 15 min per IP; 5 wrong codes lock the account's codes for 15 min | `routes/auth.js`, `services/mfa-recovery.js` |
| Failed-login reports | 30 per 15 min per IP; alert email after 5 wrong passwords in 15 min | `routes/auth.js`, `services/security-alerts.js` |
| Usage alerts | 50 refused requests in an hour; an hour with ≥100 requests and 3× the key's usual | `services/usage-metrics.js` |
| Allowance warnings | Email and bell at 80% and 100% | `services/usage-metrics.js` |

## When a limit is reached

The API answers `429` with a message naming the limit, `quota` details
(`used`, `limit`, `remaining`, `resetsAt`) where there is an allowance, and a
`Retry-After` header. `X-RateLimit-Limit`, `X-RateLimit-Remaining` and
`X-RateLimit-Reset` are sent on successful product API responses too.

## Tests

`tests/supabase/limits.test.mjs` checks each limit at its boundary using the
real enforcing code:

- daily allowance of 500: request 499 and 500 succeed, 501 gets `429` with the reset time
- Pro 15,000 and Pro Max 20,000: product 14,999/15,000 (19,999/20,000) delivered, the next gets `429`; a page larger than what is left is cut to fit exactly
- IP limits: request 60 (and 300) succeeds, 61 (301) gets `429` with `Retry-After`; another IP is counted separately
- Free Trial: 50 products allowed, 51 refused
- repeat guard: a repeat at 1,999 ms is reused, at 2,000 ms it is a new request
- the published numbers (`LIMITS`) match the enforcing constants

Run with `npm run test:supabase`.
