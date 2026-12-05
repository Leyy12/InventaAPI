-- Security alerts (services/security-alerts.js).
-- security_events: one row per security event of an account (new device, failed
--   sign-ins, password/MFA changes, API key changes), shown in its security log.
-- security_state: one row per account: known devices and sessions, recent failed
--   sign-ins and when each alert type was last emailed (throttling).
-- Same shape and rules as the other Inventa tables; row level security keeps them server-only.
create table if not exists public.security_events (
  id text primary key,
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now());
alter table public.security_events enable row level security;
create or replace trigger security_events_touch before update on public.security_events
  for each row execute function public.touch_updated_at();
create index if not exists security_events_user_created on public.security_events ((data->>'userId'), created_at desc);

create table if not exists public.security_state (
  id text primary key,
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now());
alter table public.security_state enable row level security;
create or replace trigger security_state_touch before update on public.security_state
  for each row execute function public.touch_updated_at();
