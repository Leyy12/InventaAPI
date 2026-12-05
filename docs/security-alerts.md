# Security alerts (email notifications for suspicious activity)

When something security-related happens to an account, its owner gets an **email**
and a **bell notification**, and the event is added to the account's **security log**
(Dashboard → Settings → Security; Admin → Settings). Each event is also written to
`audit_logs`, so admins see it on the Audit page.

## Alerts

| Alert | When | Emailed at most | Also to admins |
|---|---|---|---|
| New sign-in to your account | A sign-in from a browser + operating system the account has not used before (the first device after signup is quiet) | every 15 min | |
| Several failed sign-in attempts | 5 wrong passwords within 15 minutes | every hour | yes |
| Your password was changed | Password set with a reset code | every 15 min | |
| Two-factor authentication is on / was turned off | MFA set up or removed | every 15 min | |
| A recovery code was used | MFA recovery code used (MFA turned off) | every 15 min | yes |
| Too many wrong recovery codes | Recovery locked | every hour | yes |
| An API key was regenerated / revoked | Key replaced or revoked | always | |
| Your API key was used from a new place | A key that was already in use is called from a new website or network (IPv4 /24, IPv6 /48) | every 15 min | |
| Many refused requests on your API key | 50 refused requests (401/403/429) on one key within an hour | every hour | |
| Unusual jump in API requests | A key's requests this hour reach 100+ and are over 3× its average hour of the last 7 days | every hour | |
| Signed out on all devices | "Sign out everywhere" | always | |

("New API key created" was already emailed by the API key service.)

Emails that point to possible misuse end with what to do: reset the password,
turn on two-factor authentication and press **Sign out everywhere**.

## How each event is detected

- **New device.** The first time the API sees a Supabase sign-in session (from the
  token's `session_id`), it reads where Supabase recorded that session was created
  (`auth.sessions`: IP and browser) and compares the browser/OS with the account's
  known devices (`security_state`). Works for any client that uses the API, not only
  the dashboard. Known sessions are remembered in memory, so normal requests add no work.
- **Failed sign-ins.** Passwords are checked by Supabase directly from the browser,
  so the login pages report each wrong password to `POST /api/v1/auth/security/failed-login`.
  The reply is always `204` (it never tells whether an account exists) and the endpoint
  is limited to 30 reports per IP per 15 minutes. Wrong passwords sent to Supabase
  without the InventaAPI pages are not counted; Supabase's own sign-in rate limit still applies.
- **Password, MFA, API key events** are recorded by the API endpoints that make the change.
- **New app for an API key** uses the existing app detection (`api_key_consumers`).

Alerts never block or undo the action that triggered them; if email is not
configured, the bell notification and log entry still appear.

## API endpoints (`/api/v1/auth/security`)

| Method | Path | Purpose |
|---|---|---|
| POST | `/failed-login` `{ email }` | Report a wrong password (no sign-in needed) |
| GET | `/events` | The signed-in account's 20 most recent security events |
| POST | `/sign-out-everywhere` | End every session of the account, this one included |

## Storage

- `security_events`: one row per event (`userId`, `type`, `severity`, `title`, `ip`, `device`, `emailed`, `createdAt`).
- `security_state`: one row per account (known devices and sessions, recent failed sign-ins, last email time per alert type).

Both are server-only (row level security on, not reachable through `client-db`).

## Release steps

1. ~~Apply `supabase/migrations/20261205010000_security_alerts.sql`~~ (applied 2026-12-05).
2. Email delivery must be configured (`EMAIL_DELIVERY_PROVIDER`, see `.env.example`): checked, Gmail SMTP is set on the API project for production and preview.

## Tests

`node --test tests/supabase/security-alerts.test.mjs`: device detection, new-device
alert, failed-sign-in threshold and throttling, per-type throttling, failure safety,
the failed-login endpoint not revealing accounts, sign out everywhere, MFA on/off alerts.
