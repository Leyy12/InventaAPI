# InventaAPI – System Revision Checklist

This list covers changes to the system only. Paper revisions are left out: Chapter 4 endpoints, references, RRL, diagrams, images, methodology, screenshots, recommendations, BMC and "n.d." citations.

---

## A. Security

### 1. Email alerts for suspicious activity: done, see [security-alerts.md](security-alerts.md)
- [x] Decide which events count as suspicious:
  - [x] Several failed logins in a row (5 in 15 minutes)
  - [x] Login from a new device (new browser + operating system; IP shown in the email)
  - [x] API key used from a new website or network
  - [x] Sudden jump in requests (more than 3× the key's usual hourly volume, at least 100 in the hour)
  - [x] Repeated 401/403/429 responses on one API key (50 within an hour)
  - [x] API key created, revoked or regenerated
  - [x] Password changed (email change is not offered by the system)
  - [x] Two-factor authentication turned on/off, recovery code used or locked
- [x] Add `security_events` and `security_state` tables (migration)
- [x] Record events from sign-in sessions, password reset, MFA and API key endpoints
- [x] Send alert emails through the existing `services/email-delivery.js` and `services/customer-notify.js`
- [x] Include in the email: what happened, when (Philippine time), IP and device, and what to do if it wasn't you
- [x] Throttle alerts (at most 1 email per type per account every 15 minutes; failed sign-ins hourly)
- [x] Notify the admin (bell) for failed sign-ins and recovery-code events; all events go to the Audit log
- [x] Add a security log in Settings → Security (dashboard) and Admin Settings, with "Sign out everywhere"
- [x] Unit tests: each trigger fires, throttling works, email content is correct (`tests/supabase/security-alerts.test.mjs`)
- [x] Release: `security_events` / `security_state` migration applied; email delivery checked (Gmail SMTP)

### 2. Multi-factor authentication (MFA): done, see [mfa.md](mfa.md)
- [x] Choose a method: TOTP authenticator app (Supabase Auth MFA)
- [x] Turn on Supabase Auth MFA (TOTP)
- [x] Add a setup page in the dashboard: QR code, then confirm with the first code (Settings → Security)
- [x] Generate one-time recovery codes (hashed, shown once, with copy and download)
- [x] Ask for the code at login when MFA is on (dashboard and admin panel)
- [x] Server refuses password-only sessions of accounts with MFA, on every signed-in endpoint
- [x] Make MFA required for admin accounts (setup step at admin login, `ADMIN_MFA_REQUIRED`)
- [x] Rate-limit and lock out wrong recovery codes (5 tries, then 15 minutes); authenticator codes are limited by Supabase
- [x] Audit log entries for recovery codes created, used and locked
- [x] Also ask for MFA again before sensitive actions: create/replace/revoke an API key, plan checkout, delete the account, new recovery codes (code from the last 10 minutes, `MFA_REAUTH_REQUIRED`). Password change already needs an emailed code; there is no email change
- [x] Email alert when MFA is turned on or off, or a recovery code is used
- [x] Tests: assurance level, refusal without code, admin rule, recovery codes, lockout (`tests/supabase/mfa.test.mjs`)
- [x] Release: `mfa_recovery_codes` migration applied
- [ ] Release: deploy API and both apps; each admin sets up MFA

---

## B. Usage and limits

### 3. Usage count: done, see [usage-count.md](usage-count.md)
- [x] Count requests per API key and per account: today, this month, last 7/30/90 days (`api_usage_daily`)
- [x] Count by endpoint and status code (2xx/4xx/5xx and each code), refused requests included
- [x] Show it in the customer dashboard:
  - [x] "X of Y requests used today" (already on Overview, with remaining and % used)
  - [x] Products used vs. limit and monthly variant allowance (already on Overview for each plan)
  - [x] Daily usage chart with hover details and a table view (Analytics → API usage)
  - [x] Per-key table, by endpoint, by status code, error rate
- [x] Show usage for every account in the admin panel (Admin → API Usage, `GET /api/v1/admin/usage`)
- [x] Return usage headers on every API response: `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset` (+ `Retry-After` on 429)
- [x] Add a `GET /api/v1/account/usage` endpoint
- [x] Email warnings at 80% and 100% of the daily or monthly allowance
- [x] Tests (`tests/supabase/usage-metrics.test.mjs`)
- [x] Release: `api_usage_daily` migration applied
- [ ] Check after deploy that the counts match `account_api_usage` and the API history

### 4. Define and show the limits (so they can be discussed) ✅
- [x] Write the current limits in one place: `functions/system-limits.mjs` (the enforcing code imports its numbers from it; `GET /api/v1/limits` returns them as JSON)
  - [x] IP rate limit: 300 requests/min for `/api`, 60 requests/min for `/daas` (per IP)
  - [x] Trial: 7 days, up to 50 products, 1 API key, no allowance used
  - [x] Pro: 1 key, up to 7,500 products on it, 15,000 products delivered/month (each variant counts as one). The old "500 requests/day" no longer applies to paid plans
  - [x] Pro Max: 1 key across 3 segments, up to 15,000 products on it, 20,000 products delivered/month (shared)
  - [x] Request body size: 1 MB (payment webhooks) / 10 MB (everything else)
  - [x] Repeated-request guard window: 2 seconds
  - [x] Sign-in and security limits (verification emails, recovery codes, failed-login alerts, usage alerts)
- [x] Show the limits on the pricing page (landing page plan cards), in the docs (`/docs#limits`) and in the dashboard (Plan & Billing, with "Your plan" marked)
- [x] Return clear 429 responses (message, which limit, when it resets, `Retry-After` header)
- [x] Check that each limit is reached at the right number: `tests/supabase/limits.test.mjs` (daily allowance 499 → 500 OK, 501 → 429; Pro 15,000 / Pro Max 20,000 products; IP 60 and 300 per minute; Trial 50 products; 2-second repeat window)

Details: [docs/limits.md](limits.md).

---

## C. Reliability and accuracy

### 5. Load testing: full coverage and recorded results (items 6, 15, 20)
Current state: smoke and load tests were run. The deployed 20-user test from the laptop failed (p95 2.75 s, p99 8.72 s, 90.92% checks passed). The Grafana Cloud run passed. The scripts, the local test stack and the database timeouts are ready (December 2026); running the tests and recording the results was skipped for now at the owner's request.

- [ ] Run every k6 script in `tests/load/` against local and deployed, and save the results:
  - [ ] Smoke (`smoke.js`)
  - [ ] Load (`load.js`), normal expected users
  - [ ] Stress (`stress.js`), raise users until the system breaks; record the breaking point
  - [ ] Spike (`spike.js`), sudden jump such as 5 → 100 users
  - [ ] Rate limit (`rate-limit.js`), confirm 429s appear at the limit and not before
  - [ ] DaaS catalog (`daas-catalog.js`), the main data endpoint
  - [x] Add a soak/endurance test (moderate load for 30–60 minutes) to find memory leaks and slowdowns: `k6 run -e STAGES=soak tests/load/endpoints.js` (30 users, 30 min, `SOAK_MINUTES`); `tests/load/local/run-all.sh` samples server memory. Not run yet
- [ ] Cover all major endpoints: auth, products, catalog, API keys, reports, checkout and webhook (sandbox)
  - [x] `tests/load/endpoints.js`: sign-in check, products, catalog, API keys, usage, notifications, reports, admin and the payment webhook, one account and key per virtual user
  - [ ] Checkout: left out for now, because each call creates a PayMongo checkout session (even in test mode)
- [x] Record for each run: VUs, duration, total requests, requests/sec, avg/median/p90/p95/p99, error rate, checks passed (every script saves them, also per endpoint, as text and JSON through `tests/load/summary.js`)
- [ ] Failure concerns:
  - [ ] Find out why the deployed laptop run failed (network vs. cold start vs. database)
  - [ ] Reduce cold starts (keep-warm cron, smaller bundle, region next to Supabase)
    - [x] Region next to Supabase: the API runs in Vercel `sin1` (Singapore), the same region as the Supabase project (`ap-southeast-1`)
    - [ ] Keep-warm cron and a smaller bundle
  - [ ] Add caching or indexes for slow queries
  - [x] Write down what happens on failure: timeouts, retries, error messages, no partial writes ([failure-behaviour.md](failure-behaviour.md)); the database now has connection, statement and query time limits
  - [ ] Re-run the failed test after the fixes and record before vs. after
- [ ] Export Grafana dashboards and k6 summaries (JSON/HTML) as evidence
- [ ] Update `docs/TEST-RESULTS.txt` with every result, passed or failed

### 6. API accuracy and request consistency: done, see [api-accuracy.md](api-accuracy.md)
- [x] Same request, same response: 5 repeated reads return identical products in the same order; pages cover the catalog exactly once
- [x] Data accuracy: every product returned is compared field by field with the stored row (name, segment, category, SKU, size, every variant's stock). Prices are never sent by the Product API; the test checks none leak
- [x] Concurrent writes don't lose updates: 12 concurrent stock changes and 8 concurrent catalog reads (allowance and request counters) all counted exactly
- [x] Each key only returns its own products; a Trial only its segment; `?segment=` and variant selections respected; archived, draft and missing products never sent
- [x] One response format: `success: true` on success; `success: false`, `code`, `message`, `error` on every error (`services/response-format.js`)
- [x] Correct status codes: JSON `404` for unknown paths, `400` for broken JSON (was `500`), `400` for bad catalog `page`/`segment` (was `200`), `401`/`403` on notifications (was open to anyone)
- [x] Input validated on write endpoints; unknown fields refused with `400 UNKNOWN_FIELD`
- [x] Automated accuracy test: `tests/supabase/api-accuracy.test.mjs` (real app, real Postgres)
- [x] Accuracy recorded: 378/378 checks (100%) after the fixes; 356/374 (95.19%) on the code before
- [ ] Check after deploy: run the format and status-code cases against the deployed API

---

## D. Usability

### 7. Improve the SUS score (currently 68, about average): not being done for now
Skipped at the owner's request (December 2026). The list is kept for later.

- [ ] Find the low-scoring SUS questions and the respondent comments
- [ ] Fix the main pain points, for example:
  - [ ] Shorter, clearer onboarding (sign up → first API key → first request)
  - [ ] Guided tour or tooltips on the dashboard
  - [ ] Clearer error messages that say how to fix the problem
  - [ ] Copyable code samples (cURL, JavaScript, Python) in the docs and playground
  - [ ] Mobile-friendly layout, consistent buttons and labels
  - [ ] Usage and limits visible at a glance (ties into item 3)
- [ ] Run SUS again with the same or more respondents, aiming for at least 80
- [ ] Compare the before and after scores

---

## E. Data and business features

### 8. More specific inventory data: done, see [inventory-data.md](inventory-data.md)
- [x] Add store-level data: store name, branch and location (`stores` on each product, up to 50)
- [x] Add store type: supermarket, convenience, pharmacy, hardware, membership/warehouse store (common spellings accepted)
- [x] Make brand a filterable field (`?brand=`), plus a brand list endpoint (`GET /daas/v1/brands`); `brand` is now sent with each product
- [x] Add filters by store and by store type (`?store=`, `?store_type=membership`), plus a store list endpoint (`GET /daas/v1/stores`)
- [x] Add stock per store or branch (`stock` on each store entry)
- [x] Update the product contract, CSV import (one store per row) and admin catalog forms (Stores section, "Sold at" table; merging duplicates keeps every store)
- [x] Add a database migration with indexes on brand and store (`20261207000000_product_brand_store_indexes.sql`)
- [x] Update the docs and playground examples
- [x] Release: migration applied to the Supabase project (3 indexes, all valid)
- [ ] Add store data to the catalog (admin form or CSV)

### 9. Pay-as-you-go subscription
See [pay-as-you-go.md](pay-as-you-go.md).
- [x] Set the pricing model: ₱50 per 1,000 products (each variant counts as one, as on Pro and Pro Max), with no monthly fee
- [x] Add a PAYG plan in the entitlements, alongside Trial, Pro and Pro Max ("Pay as you go": one key for all segments, no expiry)
- [x] Meter usage per billing period (reuse the usage count from item 3): products per calendar month, bucket `payg`
- [x] Choose a billing method:
  - [x] Prepaid credits (top up ₱100 / ₱500 / ₱1,000 through PayMongo, deducted per product sent)
  - [ ] ~~Or postpaid, with a monthly invoice generated from usage~~ (not chosen)
- [x] Show remaining balance, cost so far and estimated monthly cost in the dashboard (Plan & Billing)
- [x] Email low-balance warnings at 20% and 0%
- [x] Decide what happens at zero balance: `402 PAYG_BALANCE_EMPTY` with a clear message; spending cap reached: `429`
- [x] Let users set a spending cap (monthly, optional)
- [x] Update the pricing page, `services/payment-contract.js` and checkout/webhook
- [x] Tests: metering accuracy, deductions, top-up, zero balance, switching plans (`tests/supabase/payg.test.mjs`)
- [ ] Release: apply `20261207010000_account_credits.sql` to the Supabase project

---

## Suggested order

1. Load testing fixes and full results (5): known failures with no recorded results yet
2. Usage count and limits (3, 4): Pay-as-you-go and the alerts depend on them
3. MFA (2) and suspicious-activity alerts (1)
4. API accuracy tests (6)
5. Specific inventory data (8)
6. Pay-as-you-go (9)
7. Usability fixes, then a second SUS test (7), done last so it covers every change
