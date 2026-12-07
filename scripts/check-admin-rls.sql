-- F-0219 regression check: who does public.is_admin() say is an admin?
--
-- Runs entirely inside ONE transaction that ends in ROLLBACK, so it leaves no
-- trace: the throwaway test user it creates is never committed.
--
-- Run it (as postgres) AFTER applying
-- supabase/migrations/2026_12_06_app_admins_allowlist.sql, either:
--   * Supabase dashboard -> SQL editor -> paste this file -> Run, or
--   * psql "<db connection string>" -v ON_ERROR_STOP=1 -f scripts/check-admin-rls.sql
--
-- Pass: the output ends with "F-0219 checks: all passed".
-- Fail: it stops at the first failed check with an ERROR naming it.
--
-- Checks:
--   1. a brand-new account that is not a client and not an affiliate is NOT admin
--   2. that account sees 0 rows of public.clients (the admin policy no longer lets it in)
--   3. a seeded admin (a row in app_admins) IS admin
--   4. anon (no signed-in user) is NOT admin
--   5. a signed-in user cannot read, insert, update or delete the admin list

begin;

-- ── setup, as postgres ──
do $$
declare
  fresh uuid := gen_random_uuid();
  adm   uuid;
begin
  insert into auth.users (id, aud, role, email, created_at, updated_at)
  values (fresh, 'authenticated', 'authenticated', 'f0219-check-' || fresh || '@example.invalid', now(), now());

  select user_id into adm from public.app_admins order by created_at limit 1;
  if adm is null then
    raise exception 'F-0219 setup: app_admins is empty, so no admin can be checked';
  end if;
  if exists (select 1 from public.clients where user_id = adm)
     or exists (select 1 from public.affiliates where user_id = adm) then
    raise notice 'note: the seeded admin is also a client/affiliate row';
  end if;

  perform set_config('f0219.fresh', fresh::text, true);
  perform set_config('f0219.admin', adm::text,   true);
end $$;

-- ── 1 + 2: the fresh, tenant-less user ──
select set_config('request.jwt.claims',
  json_build_object('sub', current_setting('f0219.fresh'), 'role', 'authenticated')::text, true);
set local role authenticated;

do $$
begin
  if public.is_admin() then
    raise exception 'F-0219 FAIL 1: a fresh non-client, non-affiliate account IS admin';
  end if;
  raise notice 'PASS 1: fresh non-client, non-affiliate account is not admin';

  if (select count(*) from public.clients) <> 0 then
    raise exception 'F-0219 FAIL 2: a fresh account can read rows of public.clients';
  end if;
  raise notice 'PASS 2: fresh account sees 0 clients';
end $$;

-- ── 5: a signed-in user can neither read nor change the admin list ──
do $$
declare
  me uuid := auth.uid();
  stmt text;
begin
  foreach stmt in array array[
    'select 1 from public.app_admins limit 1',
    format('insert into public.app_admins (user_id) values (%L)', me),
    format('update public.app_admins set user_id = %L', me),
    'delete from public.app_admins'
  ] loop
    begin
      execute stmt;
      raise exception 'F-0219 FAIL 5: authenticated was allowed: %', stmt;
    exception when insufficient_privilege then
      null;
    end;
  end loop;
  if public.is_admin() then
    raise exception 'F-0219 FAIL 5: fresh account became admin by writing app_admins';
  end if;
  raise notice 'PASS 5: authenticated cannot read, insert, update or delete app_admins';
end $$;

reset role;

-- ── 3: the seeded admin ──
select set_config('request.jwt.claims',
  json_build_object('sub', current_setting('f0219.admin'), 'role', 'authenticated')::text, true);
set local role authenticated;

do $$
begin
  if not public.is_admin() then
    raise exception 'F-0219 FAIL 3: the seeded admin is NOT admin';
  end if;
  raise notice 'PASS 3: seeded admin is admin';
end $$;

reset role;

-- ── 4: anon ──
select set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
set local role anon;

do $$
begin
  if public.is_admin() then
    raise exception 'F-0219 FAIL 4: anon is admin';
  end if;
  raise notice 'PASS 4: anon is not admin';
end $$;

reset role;

do $$ begin raise notice 'F-0219 checks: all passed'; end $$;

rollback;
