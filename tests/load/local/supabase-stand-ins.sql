-- LOCAL LOAD TESTS ONLY: the parts of a Supabase database that the migrations and the
-- API expect, for a plain local Postgres. Never run this against Supabase.
do $$ begin create role anon; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
do $$ begin create role service_role; exception when duplicate_object then null; end $$;
create schema if not exists auth;
create schema if not exists storage;
create schema if not exists extensions;
create table if not exists auth.users (id uuid primary key, email text, raw_app_meta_data jsonb default '{}',
  created_at timestamptz default now(), email_confirmed_at timestamptz, banned_until timestamptz, deleted_at timestamptz);
create table if not exists auth.sessions (id uuid primary key, user_id uuid, ip inet, user_agent text,
  created_at timestamptz default now(), updated_at timestamptz default now(), not_after timestamptz, aal text);
create table if not exists storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table if not exists storage.objects (id uuid default gen_random_uuid(), bucket_id text, name text);
create or replace function auth.uid() returns uuid language sql as $f$ select null::uuid $f$;
create or replace function auth.role() returns text language sql as $f$ select 'service_role' $f$;
create or replace function auth.jwt() returns jsonb language sql as $f$ select '{}'::jsonb $f$;
