-- Two-factor sign-in recovery codes (services/mfa-recovery.js): one row per account
-- with SHA-256 hashes of its unused one-time codes, the wrong-code counter and the
-- lock time. The codes themselves are shown once and never stored. Same shape and
-- rules as the other Inventa tables; row level security keeps it server-only.
create table if not exists public.mfa_recovery_codes (
  id text primary key,
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now());
alter table public.mfa_recovery_codes enable row level security;
create or replace trigger mfa_recovery_codes_touch before update on public.mfa_recovery_codes
  for each row execute function public.touch_updated_at();
