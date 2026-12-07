-- Admin sign-in codes sent by email (services/mfa-email.js): one row per Supabase
-- sign-in session (id = session id) with the SHA-256 hash of the current code, its
-- expiry, send and try counters, and when the session was confirmed. Same shape and
-- rules as the other Inventa tables; row level security keeps it server-only.
create table if not exists public.mfa_email_codes (
  id text primary key,
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now());
alter table public.mfa_email_codes enable row level security;
create or replace trigger mfa_email_codes_touch before update on public.mfa_email_codes
  for each row execute function public.touch_updated_at();
