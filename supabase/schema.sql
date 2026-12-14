-- =====================================================================
-- Gym Tracker: database setup for Supabase.
-- Run this once in your project: Supabase dashboard → SQL Editor →
-- New query → paste everything → Run. Running it again is safe.
--
-- Each table stores one record per split / workout / custom exercise:
--   id          the app's own id for the record
--   user_id     who owns it (filled in automatically from the login)
--   data        the record itself, as JSON
--   deleted     true when the record was deleted (so other devices learn about it)
--   updated_at  set by the database on every change; used to fetch only new changes
--
-- Row level security makes sure each signed-in user can only read and
-- write their own rows. That is what keeps your data private, so the
-- publishable/anon key in config.js is safe to be public.
-- =====================================================================

create table if not exists public.templates (
  id         text primary key,
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  data       jsonb,
  deleted    boolean not null default false,
  updated_at timestamptz not null default now()
);

create table if not exists public.sessions (
  id         text primary key,
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  data       jsonb,
  deleted    boolean not null default false,
  updated_at timestamptz not null default now()
);

create table if not exists public.custom_exercises (
  id         text primary key,
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  data       jsonb,
  deleted    boolean not null default false,
  updated_at timestamptz not null default now()
);

create index if not exists templates_user_updated_idx        on public.templates (user_id, updated_at);
create index if not exists sessions_user_updated_idx         on public.sessions (user_id, updated_at);
create index if not exists custom_exercises_user_updated_idx on public.custom_exercises (user_id, updated_at);

-- The database, not the phone's clock, decides updated_at.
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

-- Only signed-in users, and only their own rows.
alter table public.templates        enable row level security;
alter table public.sessions         enable row level security;
alter table public.custom_exercises enable row level security;

drop policy if exists "Own rows only" on public.templates;
create policy "Own rows only" on public.templates
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Own rows only" on public.sessions;
create policy "Own rows only" on public.sessions
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Own rows only" on public.custom_exercises;
create policy "Own rows only" on public.custom_exercises
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.templates        to authenticated;
grant select, insert, update, delete on public.sessions         to authenticated;
grant select, insert, update, delete on public.custom_exercises to authenticated;
