-- =====================================================================
-- Gym Tracker: database setup for Supabase.
-- Run in your project: Supabase dashboard → SQL Editor → New query →
-- paste everything → Run. Safe to run again: it brings an existing
-- database up to date without touching your data.
--
-- Each table stores one record per split / workout / custom exercise:
--   user_id     who owns it (filled in from the login)
--   id          the app's own id for the record (unique per user)
--   data        the record itself, as JSON
--   deleted     true when the record was deleted (so other devices learn about it)
--   updated_at  set by the database on every change; used to fetch only new changes
--
-- Who can use the data: ONLY accounts listed in private.allowed_users.
-- Everyone else, signed in or not, can't read or write anything.
-- After creating your account, add yourself (see the bottom of this file).
-- =====================================================================

-- ---------- Allowlist (in a schema the public API can't reach) ----------

create schema if not exists private;

create table if not exists private.allowed_users (
  user_id  uuid primary key references auth.users (id) on delete cascade,
  added_at timestamptz not null default now()
);
alter table private.allowed_users enable row level security; -- no policies: not readable through the API

create or replace function private.is_allowed()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from private.allowed_users where user_id = (select auth.uid()));
$$;

revoke all on function private.is_allowed() from public, anon;
grant usage on schema private to authenticated;
grant execute on function private.is_allowed() to authenticated;

-- ---------- Tables ----------

create table if not exists public.templates (
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id         text not null,
  data       jsonb,
  deleted    boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

create table if not exists public.sessions (
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id         text not null,
  data       jsonb,
  deleted    boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

create table if not exists public.custom_exercises (
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id         text not null,
  data       jsonb,
  deleted    boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

-- Older versions used "id" alone as the key; make it unique per user instead.
alter table public.templates        drop constraint if exists templates_pkey;
alter table public.templates        add  constraint templates_pkey        primary key (user_id, id);
alter table public.sessions         drop constraint if exists sessions_pkey;
alter table public.sessions         add  constraint sessions_pkey         primary key (user_id, id);
alter table public.custom_exercises drop constraint if exists custom_exercises_pkey;
alter table public.custom_exercises add  constraint custom_exercises_pkey primary key (user_id, id);

-- Sanity limits: ids look like the app's ids, and one record can't exceed 256 KB.
-- (NOT VALID = only checked for new and changed rows.)
alter table public.templates        drop constraint if exists templates_id_format;
alter table public.templates        add  constraint templates_id_format        check (id ~ '^[A-Za-z0-9_-]{1,64}$') not valid;
alter table public.sessions         drop constraint if exists sessions_id_format;
alter table public.sessions         add  constraint sessions_id_format         check (id ~ '^[A-Za-z0-9_-]{1,64}$') not valid;
alter table public.custom_exercises drop constraint if exists custom_exercises_id_format;
alter table public.custom_exercises add  constraint custom_exercises_id_format check (id ~ '^[A-Za-z0-9_-]{1,64}$') not valid;

alter table public.templates        drop constraint if exists templates_data_size;
alter table public.templates        add  constraint templates_data_size        check (data is null or octet_length(data::text) <= 262144) not valid;
alter table public.sessions         drop constraint if exists sessions_data_size;
alter table public.sessions         add  constraint sessions_data_size         check (data is null or octet_length(data::text) <= 262144) not valid;
alter table public.custom_exercises drop constraint if exists custom_exercises_data_size;
alter table public.custom_exercises add  constraint custom_exercises_data_size check (data is null or octet_length(data::text) <= 262144) not valid;

create index if not exists templates_user_updated_idx        on public.templates (user_id, updated_at);
create index if not exists sessions_user_updated_idx         on public.sessions (user_id, updated_at);
create index if not exists custom_exercises_user_updated_idx on public.custom_exercises (user_id, updated_at);

-- ---------- updated_at is set by the database, not the phone's clock ----------

create or replace function public.gym_touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists templates_touch on public.templates;
create trigger templates_touch before insert or update on public.templates
  for each row execute function public.gym_touch_updated_at();

drop trigger if exists sessions_touch on public.sessions;
create trigger sessions_touch before insert or update on public.sessions
  for each row execute function public.gym_touch_updated_at();

drop trigger if exists custom_exercises_touch on public.custom_exercises;
create trigger custom_exercises_touch before insert or update on public.custom_exercises
  for each row execute function public.gym_touch_updated_at();

-- ---------- Row level security: your own rows, and only if you're allowlisted ----------

alter table public.templates        enable row level security;
alter table public.sessions         enable row level security;
alter table public.custom_exercises enable row level security;

drop policy if exists "Own rows only" on public.templates;
drop policy if exists "Owner only"    on public.templates;
create policy "Owner only" on public.templates
  for all to authenticated
  using      ((select auth.uid()) = user_id and (select private.is_allowed()))
  with check ((select auth.uid()) = user_id and (select private.is_allowed()));

drop policy if exists "Own rows only" on public.sessions;
drop policy if exists "Owner only"    on public.sessions;
create policy "Owner only" on public.sessions
  for all to authenticated
  using      ((select auth.uid()) = user_id and (select private.is_allowed()))
  with check ((select auth.uid()) = user_id and (select private.is_allowed()));

drop policy if exists "Own rows only" on public.custom_exercises;
drop policy if exists "Owner only"    on public.custom_exercises;
create policy "Owner only" on public.custom_exercises
  for all to authenticated
  using      ((select auth.uid()) = user_id and (select private.is_allowed()))
  with check ((select auth.uid()) = user_id and (select private.is_allowed()));

revoke all on public.templates, public.sessions, public.custom_exercises from anon;
grant select, insert, update, delete on public.templates        to authenticated;
grant select, insert, update, delete on public.sessions         to authenticated;
grant select, insert, update, delete on public.custom_exercises to authenticated;

-- ---------- People (several people can share one login) ----------

create table if not exists public.profiles (
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id         text not null,
  data       jsonb,
  deleted    boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

alter table public.profiles drop constraint if exists profiles_id_format;
alter table public.profiles add  constraint profiles_id_format check (id ~ '^[A-Za-z0-9_-]{1,64}$') not valid;
alter table public.profiles drop constraint if exists profiles_data_size;
alter table public.profiles add  constraint profiles_data_size check (data is null or octet_length(data::text) <= 4096) not valid;

create index if not exists profiles_user_updated_idx on public.profiles (user_id, updated_at);

drop trigger if exists profiles_touch on public.profiles;
create trigger profiles_touch before insert or update on public.profiles
  for each row execute function public.gym_touch_updated_at();

alter table public.profiles enable row level security;
drop policy if exists "Owner only" on public.profiles;
create policy "Owner only" on public.profiles
  for all to authenticated
  using      ((select auth.uid()) = user_id and (select private.is_allowed()))
  with check ((select auth.uid()) = user_id and (select private.is_allowed()));

revoke all on public.profiles from anon;
grant select, insert, update, delete on public.profiles to authenticated;

-- =====================================================================
-- After running this, allow your own account (run once, with your email):
--
--   insert into private.allowed_users (user_id)
--   select id from auth.users where email = 'you@example.com'
--   on conflict do nothing;
--
-- Then turn off sign-ups: Authentication → Sign In / Providers →
-- "Allow new users to sign up" → off.
-- =====================================================================
