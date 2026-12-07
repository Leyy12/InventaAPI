# Two-factor authentication (MFA)

People can protect their account with a 6-digit code from an authenticator app
(Google Authenticator, Microsoft Authenticator, Authy, 1Password). It uses
Supabase Auth's TOTP factors; InventaAPI adds server-side enforcement and
one-time recovery codes.

## What users see

| Where | What |
|---|---|
| Dashboard → Settings → **Security** | Turn on (scan QR code, enter first code, save 10 recovery codes), make new recovery codes, turn off |
| Dashboard login | After the password: "Enter the 6-digit code", or "Lost your phone? Use a recovery code" |
| Admin login | Same code step. An admin without MFA must set it up before entering the panel |
| Admin → Settings | Two-factor card (status, new recovery codes; admins cannot turn it off) |

Using a recovery code turns MFA off for that account (its authenticator is removed),
so the person can set up a new phone. Every code works once; all codes are deleted
with the authenticator.

## How it is enforced

- **Assurance levels.** A session that only proved the password is `aal1`; after the
  authenticator code it is `aal2` (Supabase writes this in the access token).
- **API (`services/supabase-auth.js`).** `verifyIdToken` refuses an `aal1` token of an
  account that has a verified factor (`auth/mfa-required`), on every endpoint that
  checks sign-in. Admin accounts without a factor are refused with
  `auth/mfa-enrollment-required` unless `ADMIN_MFA_REQUIRED=false`.
- **Browsers (`src/lib/supabase-auth.ts`).** A session waiting for the code is not
  treated as signed in (`auth.currentUser` stays `null`), so no page opens before
  the code is entered. A page reload while waiting sends the person back to login.
- **Recovery codes (`services/mfa-recovery.js`).** Stored as SHA-256 hashes in
  `mfa_recovery_codes` (server-only table, not reachable through `client-db`).
  5 wrong codes lock recovery for 15 minutes; the endpoint is also limited to
  20 requests per IP per 15 minutes.
- **Wrong authenticator codes** are rate-limited by Supabase Auth (Dashboard →
  Authentication → Rate Limits → "Token verifications").
- **Audit log.** New recovery codes, recovery used and recovery lock-outs are
  written to `audit_logs`.

## Confirming sensitive actions

Signing in with the code is not enough on its own for these actions. The code must
have been entered in the **last 10 minutes** (`MFA_STEP_UP_MAX_AGE_MS` in
`functions/system-limits.mjs`, also in `GET /api/v1/limits` as
`security.mfaReconfirmMinutes`):

| Action | Endpoint |
|---|---|
| Create an API key | `POST /api/v1/api-keys/generate` |
| Replace an API key | `POST /api/v1/api-keys/:id/replace` |
| Revoke an API key | `DELETE /api/v1/api-keys/:id` |
| Start a plan checkout (change plan) | `POST /api/v1/checkout/create-gcash` |
| Delete the account | `POST /api/v1/account/deletion` |
| Make new recovery codes | `POST /api/v1/auth/mfa/recovery-codes` |

Otherwise the API answers `403` with `code: MFA_REAUTH_REQUIRED` and does nothing.
Both apps then show a "Confirm it's you" dialog (`MfaReconfirmDialog`), enter the code
in the same session and send the request once more (`withRecentMfa` in
`src/lib/supabase-auth.ts`). Cancel shows the refusal and nothing changes.

How the time is known: Supabase writes when each sign-in method was last used into
the access token (`amr`). Entering the code again updates the `totp` time and gives a
new token. The check is in `services/mfa-step-up.js`. Accounts without two-factor
sign-in are not asked, since they have no code.

Turning two-factor sign-in off goes straight to Supabase, which already requires a
session that entered the code. Changing the password is done with an emailed code,
which proves the email address. There is no in-app email change.

## API endpoints (`/api/v1/auth`)

| Method | Path | Session needed | Purpose |
|---|---|---|---|
| GET | `/mfa/recovery-codes` | signed in | `{ mfaEnrolled, mfaRequired, remaining }` |
| POST | `/mfa/recovery-codes` | signed in with a code from the last 10 minutes | New set of 10 codes (old ones stop working) |
| DELETE | `/mfa/recovery-codes` | signed in, MFA off | Remove codes |
| POST | `/mfa/recover` `{ code }` | password only (`aal1`) | Use a recovery code; removes the authenticator |

Enrolling, verifying and removing the authenticator itself go from the browser
straight to Supabase Auth (`supabase.auth.mfa.*`).

## Release steps

1. ~~Apply `supabase/migrations/20261205000000_mfa_recovery_codes.sql`~~ (applied 2026-12-05).
2. In Supabase → Authentication → Multi-Factor, check that **TOTP** is enabled
   (it is by default).
3. Deploy the API together with both apps. Until the admin panel is deployed,
   admins without MFA cannot use the API (set `ADMIN_MFA_REQUIRED=false` for that
   window if needed).
4. Each admin signs in once and sets up their authenticator app.

## Tests

`node --test tests/supabase/mfa.test.mjs` (also part of `npm run test:supabase`):
assurance-level parsing, refusal of password-only sessions, admin enrolment rule,
recovery code creation, hashing, one-time use, lock-out.
`tests/supabase/mfa-step-up.test.mjs`: the 10-minute rule, the `MFA_REAUTH_REQUIRED`
answer, unchanged answers for other sessions, and which routes and pages use it.
