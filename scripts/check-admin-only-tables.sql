-- Regression check for supabase/migrations/2026_12_06_admin_only_tables.sql:
-- a brand-new signed-in account (public sign-up is on) must not read or change
-- any admin-only table, while the admin still can and visitors still see the
-- published portfolio and press releases.
--
-- Runs inside ONE transaction that ends in ROLLBACK: the throwaway user and
-- every write attempt are discarded.
--
-- Run it (as postgres): Supabase SQL editor -> paste -> Run, or
--   psql "<db connection string>" -v ON_ERROR_STOP=1 -f scripts/check-admin-only-tables.sql
-- Pass: ends with "admin-only tables: all passed". Fail: stops with an ERROR
-- naming the table and the check.

begin;

do $$
declare
  fresh uuid := gen_random_uuid();
  adm   uuid;
begin
  insert into auth.users (id, aud, role, email, created_at, updated_at)
  values (fresh, 'authenticated', 'authenticated', 'admintables-check-' || fresh || '@example.invalid', now(), now());
  select user_id into adm from public.app_admins order by created_at limit 1;
  if adm is null then raise exception 'setup: app_admins is empty'; end if;
  perform set_config('chk.fresh', fresh::text, true);
  perform set_config('chk.admin', adm::text, true);

  -- Real row counts, read as postgres, for the admin comparison below.
  perform set_config('chk.n.admin_settings',      (select count(*) from public.admin_settings)::text, true);
  perform set_config('chk.n.automation_triggers', (select count(*) from public.automation_triggers)::text, true);
  perform set_config('chk.n.business_info',       (select count(*) from public.business_info)::text, true);
  perform set_config('chk.n.chatbot_faqs',        (select count(*) from public.chatbot_faqs)::text, true);
  perform set_config('chk.n.portfolio_items',     (select count(*) from public.portfolio_items)::text, true);
  perform set_config('chk.n.press_releases',      (select count(*) from public.press_releases)::text, true);
  perform set_config('chk.n.brand_kits',          (select count(*) from public.brand_kits)::text, true);
  perform set_config('chk.n.social_audits',       (select count(*) from public.social_audits)::text, true);
  perform set_config('chk.n.pub_portfolio',       (select count(*) from public.portfolio_items where published)::text, true);
  perform set_config('chk.n.pub_press',           (select count(*) from public.press_releases where published)::text, true);
end $$;

-- ── 0. catalog: every policy on these tables that applies to anyone other
--       than service_role must be admin-gated, or be one of the two known
--       narrow ones (published portfolio/press reads, a client's own kits).
--       This catches a permissive INSERT/UPDATE policy on any of the 8 tables
--       even where the behavioural checks below don't try that command. ──
do $$
declare
  bad text;
begin
  select string_agg(c.relname || '.' || p.polname, ', ') into bad
    from pg_policy p join pg_class c on c.oid = p.polrelid
   where c.relnamespace = 'public'::regnamespace
     and c.relname in ('admin_settings','automation_triggers','business_info','chatbot_faqs',
                       'portfolio_items','press_releases','brand_kits','social_audits')
     and not (p.polroles::regrole[]::text[] <@ array['service_role'])
     -- An omitted expression is NOT safe: a policy without USING allows every
     -- row, so a NULL counts as a failure wherever the command uses it.
     -- SELECT/DELETE use USING; INSERT uses WITH CHECK; UPDATE/ALL use USING,
     -- plus WITH CHECK when given (when omitted, Postgres reuses USING).
     and not (
       case p.polcmd
         when 'a' then coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') ~ '^\(?(public\.)?is_admin\(\)\)?$'
         when 'r' then coalesce(pg_get_expr(p.polqual, p.polrelid), '') ~ '^\(?(public\.)?is_admin\(\)\)?$'
         when 'd' then coalesce(pg_get_expr(p.polqual, p.polrelid), '') ~ '^\(?(public\.)?is_admin\(\)\)?$'
         else coalesce(pg_get_expr(p.polqual, p.polrelid), '') ~ '^\(?(public\.)?is_admin\(\)\)?$'
              and (p.polwithcheck is null
                   or pg_get_expr(p.polwithcheck, p.polrelid) ~ '^\(?(public\.)?is_admin\(\)\)?$')
       end
     )
     -- The two known narrow reads are exempt by name AND exact expression, so
     -- widening one of them later still fails this check.
     and not (p.polname in ('public_read_portfolio','public_read_press') and p.polcmd = 'r'
              and pg_get_expr(p.polqual, p.polrelid) = '(published = true)')
     and not (p.polname = 'brand_kits_client_owner_select' and p.polcmd = 'r'
              and regexp_replace(pg_get_expr(p.polqual, p.polrelid), '\s+', ' ', 'g')
                  = '(client_id IN ( SELECT clients.id FROM clients WHERE (clients.user_id = auth.uid())))');
  if bad is not null then
    raise exception 'FAIL catalog: policies not gated on is_admin(): %', bad;
  end if;
  raise notice 'PASS catalog: every non-service policy on the 8 tables is admin-gated or a known narrow read';
end $$;

-- ── a fresh, non-admin account ──
select set_config('request.jwt.claims',
  json_build_object('sub', current_setting('chk.fresh'), 'role', 'authenticated')::text, true);
set local role authenticated;

do $$
declare
  t text;
  n bigint;
  rc bigint;
begin
  if public.is_admin() then raise exception 'setup: the fresh account is admin'; end if;

  -- 1. reads: a fresh account sees only what visitors see
  foreach t in array array['admin_settings','automation_triggers','business_info','chatbot_faqs','brand_kits','social_audits'] loop
    execute format('select count(*) from public.%I', t) into n;
    if n <> 0 then raise exception 'FAIL read: a fresh account sees % rows of %', n, t; end if;
  end loop;
  select count(*) into n from public.portfolio_items;
  if n <> current_setting('chk.n.pub_portfolio')::bigint then
    raise exception 'FAIL read: a fresh account sees % portfolio items, expected only the % published', n, current_setting('chk.n.pub_portfolio');
  end if;
  select count(*) into n from public.press_releases;
  if n <> current_setting('chk.n.pub_press')::bigint then
    raise exception 'FAIL read: a fresh account sees % press releases, expected only the % published', n, current_setting('chk.n.pub_press');
  end if;
  raise notice 'PASS read: fresh account sees nothing admin-only, and only published portfolio/press';

  -- 2. updates and deletes reach no rows
  foreach t in array array['admin_settings','automation_triggers','business_info','chatbot_faqs','portfolio_items','press_releases','brand_kits','social_audits'] loop
    execute format('update public.%I set id = id', t);
    get diagnostics rc = row_count;
    if rc <> 0 then raise exception 'FAIL write: a fresh account updated % rows of %', rc, t; end if;
    execute format('delete from public.%I', t);
    get diagnostics rc = row_count;
    if rc <> 0 then raise exception 'FAIL write: a fresh account deleted % rows of %', rc, t; end if;
  end loop;
  raise notice 'PASS write: updates and deletes by a fresh account reach 0 rows';

  -- 3. inserts are refused (RLS raises insufficient_privilege)
  begin
    insert into public.admin_settings (key, value) values ('admintables-check', 'x');
    raise exception 'FAIL insert: a fresh account inserted into admin_settings';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.chatbot_faqs (question, answer) values ('admintables-check', 'x');
    raise exception 'FAIL insert: a fresh account inserted into chatbot_faqs';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS insert: a fresh account cannot insert admin settings or chatbot answers';
end $$;

reset role;

-- ── the admin still sees everything ──
select set_config('request.jwt.claims',
  json_build_object('sub', current_setting('chk.admin'), 'role', 'authenticated')::text, true);
set local role authenticated;

do $$
declare
  t text;
  n bigint;
begin
  if not public.is_admin() then raise exception 'setup: the seeded admin is not admin'; end if;
  foreach t in array array['admin_settings','automation_triggers','business_info','chatbot_faqs','portfolio_items','press_releases','brand_kits','social_audits'] loop
    execute format('select count(*) from public.%I', t) into n;
    if n <> current_setting('chk.n.' || t)::bigint then
      raise exception 'FAIL admin: the admin sees % of % rows of %', n, current_setting('chk.n.' || t), t;
    end if;
  end loop;
  raise notice 'PASS admin: the admin sees every row of all 8 tables';
end $$;

reset role;

-- ── a client still sees exactly their own brand kits (portal) ──
do $$
declare
  owner uuid;
  own bigint;
begin
  select c.user_id, count(*) into owner, own
    from public.brand_kits b join public.clients c on c.id = b.client_id
   where c.user_id is not null
     and not exists (select 1 from public.app_admins a where a.user_id = c.user_id)
   group by c.user_id order by count(*) desc limit 1;
  perform set_config('chk.owner', coalesce(owner::text, ''), true);
  perform set_config('chk.n.own', coalesce(own, 0)::text, true);
end $$;

select set_config('request.jwt.claims',
  json_build_object('sub', nullif(current_setting('chk.owner'), ''), 'role', 'authenticated')::text, true);
set local role authenticated;

do $$
declare
  n bigint;
begin
  if current_setting('chk.owner') = '' then
    raise notice 'SKIP owner: no client with a brand kit to check';
    return;
  end if;
  select count(*) into n from public.brand_kits;
  if n <> current_setting('chk.n.own')::bigint then
    raise exception 'FAIL owner: a client sees % brand kits, expected their own %', n, current_setting('chk.n.own');
  end if;
  raise notice 'PASS owner: a client sees exactly their own % brand kits', n;
end $$;

reset role;

-- ── visitors still see the published portfolio and press ──
select set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
set local role anon;

do $$
begin
  if (select count(*) from public.portfolio_items) <> current_setting('chk.n.pub_portfolio')::bigint
     or (select count(*) from public.press_releases) <> current_setting('chk.n.pub_press')::bigint then
    raise exception 'FAIL anon: visitors no longer see the published portfolio/press';
  end if;
  raise notice 'PASS anon: visitors still see the published portfolio and press';
end $$;

reset role;

do $$ begin raise notice 'admin-only tables: all passed'; end $$;

rollback;
