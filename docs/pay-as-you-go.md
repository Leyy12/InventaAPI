# Pay as you go

A prepaid plan with no monthly fee, next to Free Trial, Pro and Pro Max.

## Price

**₱50 per 1,000 products**, which is 5 centavos per product. Products are counted the
same way as Pro and Pro Max: each product variant a catalog response sends counts as
one (a product without variants counts as one), and a variant an app already received
this month is sent free. The plan has one API key covering Grocery, Pharmacy and
Hardware, holding up to 15,000 products (like Pro Max).

The numbers live in `functions/entitlement-limits.mjs` (`PAYG_*`) and are listed by
`GET /api/v1/limits` under `plans.payg`.

## Balance and top-ups

- The balance is in centavos, one row per account in `account_credits`
  (migration `20261207010000_account_credits.sql`).
- Top-ups are ₱100, ₱500 or ₱1,000, paid with QR Ph through the existing PayMongo
  checkout: `POST /api/v1/checkout/create-gcash` with `plan: payg_100`, `payg_500` or
  `payg_1000`. The pack, amount and credit are set by the server
  (`PAYG_TOP_UPS` in `services/payment-contract.js`); a body with `amount`, `credit`
  or `intent` is refused.
- The signed webhook adds the credit once (a repeated event adds nothing) and makes
  the account Pay as you go. The credit never expires.
- Each catalog response deducts 5 centavos for each new variant it sends, in the
  same transaction that counts it (`chargeMonthlyProducts` in
  `services/paid-monthly-quota.js`). The balance never goes below zero: when it
  can't pay for the whole page, only what it pays for is sent.

## When the balance or cap runs out

| Situation | Answer |
|---|---|
| Balance below 5 centavos | `402 PAYG_BALANCE_EMPTY`: "Top up in Plan & Billing to continue." |
| This month's spending cap reached | `429 PAYG_SPENDING_CAP_REACHED` with `Retry-After` (resets on the 1st, UTC) |

With an empty balance every catalog request is refused, including variants an app
already received this month. `X-RateLimit-Limit` / `X-RateLimit-Remaining` show how
many more products the balance and cap allow.

## Emails

An email and a bell notification when the balance falls to **20% of what it was
after the last top-up**, and again when it **runs out**. Each is sent once per
top-up.

## Spending cap

Optional, per calendar month (UTC). `PUT /api/v1/payg/cap` with
`{ "monthlyCapCentavos": 50000 }` sets ₱500; `null` removes it. Allowed values: 5
centavos to ₱1,000,000. Once this month's spending reaches the cap, requests stop with
429 even if there is balance left.

## Dashboard

Plan & Billing has a Pay-as-you-go section (`components/subscription/PaygPanel.tsx`)
reading `GET /api/v1/payg`: balance (and how many products it pays for), products
and cost this month, an estimate for the whole month at this month's pace, the cap,
top-up buttons and a warning when the balance is low, empty or capped. The landing
page pricing has a Pay-as-you-go strip and the limits table a fourth column.

## Switching plans

| From | To | What happens |
|---|---|---|
| Free, Trial, or an ended Pro / Pro Max | Top-up | Becomes Pay as you go with the credit |
| Pay as you go | Pro or Pro Max | Allowed at any time. The plan changes; unused credit stays on the account |
| Running Pro / Pro Max | Top-up | Refused (`409 MONTHLY_PLAN_ACTIVE`) until the plan ends |
| Pay as you go | Another top-up | Added to the balance; the 20% mark is reset |

Top-up orders carry no daily request terms, and the paid-terms history check
(`functions/request-contract-evidence.mjs`) skips them.

## Tests

`tests/supabase/payg.test.mjs` (11):

- Packs, crediting, duplicates, tampering and switching, through the real checkout
  and webhook code.
- Against the real app and Postgres:
  - each new variant costs 5 centavos;
  - repeats are free;
  - a partial last page, then 402;
  - the 20% and zero emails;
  - the cap's 429 with `Retry-After`;
  - 8 concurrent requests charged exactly once each;
  - the balance and cap endpoints.

```bash
TEST_DATABASE_URL=postgres://postgres@localhost:5433/inventa_test node --test tests/supabase/payg.test.mjs
```

## Release

1. Apply the migration `20261207010000_account_credits.sql` to the Supabase project.
2. Deploy.
