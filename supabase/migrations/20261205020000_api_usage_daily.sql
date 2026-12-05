-- API usage counts (services/usage-metrics.js): one row per API key per UTC day with
-- the request total and counts by status class, status code, endpoint and hour.
-- Read for the dashboard usage history and the request-spike / refused-request alerts.
-- Same shape and rules as the other Inventa tables; row level security keeps it server-only.
create table if not exists public.api_usage_daily (
  id text primary key,
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now());
alter table public.api_usage_daily enable row level security;
create or replace trigger api_usage_daily_touch before update on public.api_usage_daily
  for each row execute function public.touch_updated_at();
create index if not exists api_usage_daily_user_day on public.api_usage_daily ((data->>'userId'), (data->>'day'));
