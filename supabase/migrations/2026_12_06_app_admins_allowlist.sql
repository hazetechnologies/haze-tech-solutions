-- F-0219: is_admin() treated EVERY signed-in account that is not a client or an
-- affiliate as an admin. Public sign-up is on, so anyone who registered became
-- an admin of every is_admin()-gated table (clients, projects, invoices, leads,
-- affiliates, commissions, blog_posts, notifications, chat_messages, ...).
--
-- Fix: an explicit allowlist table, public.app_admins, and is_admin() reads
-- ONLY that. A new sign-up is in no list, so it is not an admin.
--
-- Project: ioxpfvxcsclgmwyslxjj. Apply by hand in the Supabase SQL editor (runs
-- as postgres). Check afterwards with scripts/check-admin-rls.sql.
--
-- Seeded admin: info@hazetechsolutions.com, the only tenant-less account that
-- has ever signed in (company domain, the account the admin portal uses). The
-- other tenant-less account on 2026-12-06 (an unused duplicate affiliate login,
-- banned, never signed in) is intentionally NOT seeded.
--
-- To add an admin later (SQL editor, as postgres):
--   insert into public.app_admins (user_id)
--   select id from auth.users where lower(email) = lower('<email>');
-- Also add the email to the ADMIN_EMAILS env var on Vercel; the api/* routes
-- gate on that list (api/_lib/require-admin.js), the database gates on this one.

begin;

create table if not exists public.app_admins (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

-- RLS on with NO policies, and no table privileges for the client roles: the
-- anon key and a signed-in user's token can neither read nor change the list.
-- Only postgres / service_role (BYPASSRLS) and is_admin() (SECURITY DEFINER,
-- owned by postgres) can see it.
alter table public.app_admins enable row level security;
alter table public.app_admins owner to postgres;
revoke all on table public.app_admins from public, anon, authenticated;

insert into public.app_admins (user_id)
select id from auth.users where lower(email) = 'info@hazetechsolutions.com'
on conflict (user_id) do nothing;

-- Fail closed on the lock-out side too: if the seed matched nobody (email
-- changed, account deleted) abort instead of leaving the admin portal with no
-- admins.
-- Also fail closed on the other side: the list must be EXACTLY the intended
-- account. If app_admins already existed with other rows (e.g. someone ran an
-- old script that seeded every tenant-less user), abort rather than keep them.
do $$
declare
  intended uuid;
begin
  select id into intended from auth.users where lower(email) = 'info@hazetechsolutions.com';
  if intended is null or not exists (select 1 from public.app_admins where user_id = intended) then
    raise exception 'F-0219: info@hazetechsolutions.com is not in app_admins after seeding; refusing to repoint is_admin()';
  end if;
  if exists (select 1 from public.app_admins where user_id <> intended) then
    raise exception 'F-0219: app_admins holds accounts other than info@hazetechsolutions.com; review them before applying';
  end if;
end $$;

-- auth.uid() is null for anon, so anon matches no row and gets false.
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.app_admins where user_id = auth.uid());
$$;

-- CREATE OR REPLACE keeps the previous owner. Pin it to postgres so the
-- SECURITY DEFINER body runs as a role that can read app_admins.
alter function public.is_admin() owner to postgres;
-- Every policy that calls is_admin() runs as the caller's role, so the client
-- roles keep EXECUTE (unchanged from before this migration).
grant execute on function public.is_admin() to anon, authenticated, service_role;

commit;

-- ── ROLLBACK (restores the exact definition that was live on 2026-12-06) ──
-- WARNING: this re-opens F-0219 (every non-client, non-affiliate account is an
-- admin). Only use it if the allowlist locks the real admin out.
--
-- begin;
-- create or replace function public.is_admin()
--  returns boolean
--  language sql
--  volatile
--  security definer
--  set search_path to 'public'
-- as $function$
--   select not exists (select 1 from clients    where user_id = auth.uid())
--      and not exists (select 1 from affiliates where user_id = auth.uid());
-- $function$;
-- alter function public.is_admin() owner to postgres;
-- drop table if exists public.app_admins;
-- commit;
