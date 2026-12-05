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
| Email + bell | At 80% and at 100% of the allowance (daily requests, or monthly products on paid plans), once per level per allowance window |

## API

`GET /api/v1/account/usage?days=30` (signed in; `days` 1–90):

```json
{ "today": 312, "month": 1480, "period": 6120, "errorRate": 4.4,
  "daily": [{ "day": "2026-12-05", "total": 275, "success": 266, "clientErrors": 7, "serverErrors": 2 }],
  "hoursToday": [0, 3, ...], "keys": [{ "keyId": "…", "keyName": "Grocery POS", "today": 250, "month": 1200, "period": 5000 }],
  "endpoints": { "catalog": 5800 }, "codes": { "200": 5850, "429": 190 } }
```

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

`node --test tests/supabase/usage-metrics.test.mjs`
