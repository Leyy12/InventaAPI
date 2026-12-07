-- Pay-as-you-go prepaid credit (services/payg-credits.js): one row per account with
-- the balance in centavos, the balance after the last top-up (for the 20% warning),
-- totals and the optional monthly spending cap. Top-ups are added by the PayMongo
-- webhook; the catalog deducts 5 centavos per product variant it sends.
-- Same shape and rules as the other Inventa tables; row level security keeps it server-only.
create table if not exists public.account_credits (
  id text primary key,
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now());
alter table public.account_credits enable row level security;
create or replace trigger account_credits_touch before update on public.account_credits
  for each row execute function public.touch_updated_at();
