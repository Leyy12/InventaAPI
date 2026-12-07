# API usage count

Every DaaS request made with a recognised API key is counted, including refused
ones (401, 403, 429). Counts live in `api_usage_daily`: one row per key per UTC day
with the total and counts by status class, status code, endpoint and hour
(`services/usage-metrics.js`, mounted on the DaaS router as `usageMeter()`).

## Where people see it

| Where | What |
|---|---|
| Dashboard → Overview (existing) | Requests used today, daily limit, remaining; monthly products for paid plans |
| Dashboard → Analytics → **API usage** | Requests today / this month / last 7, 30 or 90 days, error rate; requests-per-day chart (hover for successful / refused / server errors, or "Show as table"); per-key table; by endpoint; by status code |
| Every DaaS response | `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset` (Unix seconds) for the account allowance; `Retry-After` on 429. Exposed to browsers through CORS. |
| Admin panel → **API Usage** | Every account: requests today / this month / last 7, 30 or 90 days, accounts with requests, error rate; requests-per-day chart for all accounts (hover, or "Show as table"); a table with one line per account (name, email, plan, today, month, period, error rate, keys, last request), searchable and sortable; by endpoint and by status code |
| Email + bell | At 80% and at 100% of the allowance (daily requests, or monthly products on paid plans), once per level per allowance window |

## API

`GET /api/v1/account/usage?days=30` (signed in; `days` 1–90):

```json
{ "today": 312, "month": 1480, "period": 6120, "errorRate": 4.4,
  "daily": [{ "day": "2026-12-05", "total": 275, "success": 266, "clientErrors": 7, "serverErrors": 2 }],
  "hoursToday": [0, 3, ...], "keys": [{ "keyId": "…", "keyName": "Grocery POS", "today": 250, "month": 1200, "period": 5000 }],
  "endpoints": { "catalog": 5800 }, "codes": { "200": 5850, "429": 190 } }
```

`GET /api/v1/admin/usage?days=30` (admins only; `days` 1–90, any other parameter is
`400 UNKNOWN_FIELD`): the same totals over every account, plus `accounts`:

```json
{ "today": 4120, "month": 18300, "period": 61200, "errorRate": 2.1, "accountCount": 38, "truncated": false,
  "daily": [...], "endpoints": {...}, "codes": {...},
  "accounts": [{ "userId": "…", "name": "Corner Mart", "email": "owner@corner.ph", "plan": "pro", "deleted": false,
    "today": 250, "month": 1200, "period": 5000, "errors": 40, "refused": 12, "errorRate": 0.8, "keys": 1, "lastDay": "2026-12-07" }] }
```

Accounts are sorted busiest first. Up to 1,000 are listed (`truncated: true` beyond
that); the totals always include every account. An account whose profile was deleted
is still listed, with `deleted: true`. The look-up reads every row since the first day
of the period: one row per key per day, so it stays small. If it grows large, add an
index on `data->>'day'`.

## Usage-based security alerts

Also in `services/usage-metrics.js`, sent through the security alerts (`docs/security-alerts.md`):

- **Many refused requests on your API key:** 50 refused requests (401/403/429) on one key within an hour.
- **Unusual jump in API requests:** a key's requests in the current hour reach 100 (checked again at 200, 400, …) and are more than 3× its average hour over the previous 7 days. Keys with no history are not compared.

## Notes

- Counting is best effort and never fails a request. Cached repeat responses
  (`daas-repeat-guard`) and requests with an unknown key are not counted (they are
  not charged either; unknown keys are in the audit log as "Authentication Failure").
- The allowance itself is still enforced by `account_api_usage` / `account_paid_monthly_usage`;
  these counts are for reporting and alerts.

## Tests

`node --test tests/supabase/usage-metrics.test.mjs` (also covers the admin totals, which
must agree with each account's own view, and the admin endpoint's checks)
