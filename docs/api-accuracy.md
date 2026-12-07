# API accuracy and request consistency

What the Product API returns must match what is stored, the same request must give
the same answer, and every endpoint must answer in the same format. This page says
how that is checked and what was fixed in December 2026.

## The accuracy test

`tests/supabase/api-accuracy.test.mjs` runs the real app (`server.js`) against a real
Postgres, using a known catalog: 30 products in 3 segments, each with 1–3 variants,
plus an archived and a draft product, and 3 accounts:

- Pro Max key A: 18 products, plus the archived and draft products and an ID that
  doesn't exist. Those three must never be sent.
- Pro Max key B: the other 12 products, with only one variant selected on one of them.
- Free Trial, Grocery: 12 products from all three segments on the key. Only the
  Grocery ones may be sent, because a Trial is limited to its segment.

```bash
TEST_DATABASE_URL=postgres://postgres@localhost:5433/inventa_test node --test tests/supabase/api-accuracy.test.mjs
```

It needs a database with `supabase/migrations` applied, and is skipped without one.
It empties the tables it uses at the start, so it can be run again and again. At
the end it prints the accuracy:

```
API accuracy: 438/438 checks passed (100.00%)
```

| What is checked | How |
|---|---|
| Output matches the database | For every product returned: `id`, `name`, `brand`, `stores` (store, branch, location, type, stock), `segment`, `category`, `description`, `tags`, `sku`, `size` and every variant (SKU, size, flavor, stock), compared with the stored row. Prices are never sent by the Product API, and the test checks that none appear. |
| Each key gets only its own products | The set of IDs returned equals the key's linked, visible products, no more and no less. `meta.total` and `meta.count` agree. Key A never sees key B's products. |
| Segment scoping | A Trial account only gets its own segment's products. `?segment=` on a Pro Max key returns exactly that segment's products. |
| Variant selection | A key that selected one variant gets only that variant. |
| Same request, same response | 5 reads in a row return identical products in the same order. Walking the pages returns every product exactly once, in order, and a page past the end is empty. |
| Concurrent reads | 8 apps read at the same moment. The monthly allowance goes up by exactly 8 × the number of variants, and each request is counted once (no two see the same count). |
| Concurrent writes | 12 transactions change the same product's stock at once. All 12 changes are applied. |
| One format, right status codes | 11 requests (success, missing and wrong key, bad page, bad segment, unknown paths, signed-out request, broken JSON, unknown field, health check) get the expected status. Successes have `success: true`. Errors have `success: false`, `code`, `message` and `error`, and never a stack trace or parser message. |

Key order inside a product is not compared: Postgres `jsonb` stores keys in its own
order. Array order is compared.

### Before and after

The same test run against the code before this change (commit `3090e54`):

| | Checks passed | Accuracy |
|---|---|---|
| Before | 356 / 374 | 95.19% |
| After | 378 / 378 | 100.00% |
| After item 8 (brand and stores also compared) | 438 / 438 | 100.00% |

The data itself was already correct: every field matched the database, scoping was
right and no concurrent update was lost. The 18 failures were all in how requests
were handled, listed below.

## What was fixed

| Request | Before | After |
|---|---|---|
| `GET /api/v1/notifications?user_email=…` without signing in | `200` with that account's notifications. Anyone could also mark them read or delete them by ID | `401`. Signed in, someone else's email is `403`, and someone else's notification ID is `404` |
| Unknown path under `/api` or `/daas` | `404` HTML page | `404` JSON, `code: NOT_FOUND` |
| Broken JSON in a request body | `500`, with the parser's message in `details` | `400 INVALID_JSON` |
| A field the endpoint doesn't accept | Silently ignored (`201`) | `400 UNKNOWN_FIELD`, with the field and the list of allowed fields |
| Catalog `page` past the last page | The last page again, counted again | Empty, `hasNextPage: false` |
| Catalog `page=0` or `page=abc` | The whole catalog, counted | `400 INVALID_PAGE` |
| Catalog `segment=Toys` | `200` with no products, which looked like an empty catalog | `400 INVALID_SEGMENT` |
| Error bodies | Some had `error` only, some `error` and `message`, some a code and some a sentence | Always `success: false`, `code`, `message` and `error` |

### Response format

`services/response-format.js` adds fields to every JSON response. It never renames or
removes one, so existing clients keep working:

```
success: { success: true, ...the route's fields }
error:   { success: false, code, message, error, ...details }
```

- `code` is a stable code for programs. Most are `UPPER_SNAKE`. The data API
  (`/api/v1/client-db`) keeps its existing lowercase codes, such as `permission-denied`.
- `message` is a sentence for people.
- `error` is kept for older clients. On `/daas` it is a code; on most `/api` routes it
  is a sentence.

### Write validation

Write endpoints refuse unknown fields with `allowFields([...])`. The allowed fields
were taken from what the dashboard and admin panel actually send. The endpoints are:
API keys (generate, add products, change products, replace, history delete, block
an app), sign-up and email verification, password reset, MFA recovery, sign-out
everywhere, failed-login alerts, checkout, contact, account deletion, admin restore
and entitlements, and the playground preview. The data API (`/api/v1/client-db`)
checks the fields of each operation. Routes that already refused unknown fields
(system settings, key rename, catalog management, product submissions, free trial
and sales) are unchanged.

### Status codes

| Code | When |
|---|---|
| `200` / `201` | Success (`201` when something was created) |
| `400` | The request is wrong: bad JSON, unknown or missing field, bad query value |
| `401` | No sign-in or API key, or an invalid one |
| `403` | Signed in but not allowed: plan, blocked app, someone else's data |
| `404` | No such endpoint, or a record you can't see |
| `409` | Conflicts with the current state, such as one key per day |
| `413` | Body too large |
| `429` | Rate limit or allowance used up, with `Retry-After` |
| `500` / `503` | Server or dependency problem. Details are in the log only (see [failure-behaviour.md](failure-behaviour.md)) |
