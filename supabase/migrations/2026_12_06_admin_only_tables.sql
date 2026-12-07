-- Admin-only tables were open to ANY signed-in account.
--
-- Public sign-up is on, so "authenticated" means "anyone with an email
-- address". These policies let every such account do the following:
--   admin_settings       read + write ALL  (service credentials, chatbot and
--                                           email-responder config)
--   automation_triggers  read + write ALL  (webhook targets that fire on events)
--   business_info        read + write ALL  (facts the chatbot answers from)
--   chatbot_faqs         read + write ALL  (the chatbot's answers)
--   portfolio_items      read + write ALL  (public site content)
--   press_releases       read + write ALL  (public site content)
--   brand_kits           read ALL          (every client's brand kit)
--   social_audits        read ALL          (every prospect's audit)
--
-- Every browser reader of these tables is an admin page (src/pages/admin/*),
-- except the public portfolio/press reads, which go through the separate
-- public_read_portfolio / public_read_press policies (published = true) that
-- this migration does not touch. Clients keep reading their own brand kits
-- through brand_kits_client_owner_select, also untouched. Server routes
-- (api/*) and edge functions use the service role and bypass RLS.
--
-- is_admin() is the app_admins allowlist since 2026_12_06_app_admins_allowlist.sql.
-- Apply that one first: this file is only safe on top of it.
--
-- Regression check: scripts/check-admin-only-tables.sql (rolled back, leaves
-- no trace). Run it right after applying.
--
-- Rollback (restores the exact previous policies):
--   begin;
--   drop policy if exists admin_all_settings            on public.admin_settings;
--   create policy auth_all_settings            on public.admin_settings      for all to authenticated using (true) with check (true);
--   drop policy if exists admin_all_automation_triggers on public.automation_triggers;
--   create policy auth_all_automation_triggers on public.automation_triggers for all to authenticated using (true) with check (true);
--   drop policy if exists admin_all_business_info       on public.business_info;
--   create policy auth_all_business_info       on public.business_info       for all to authenticated using (true) with check (true);
--   drop policy if exists admin_all_chatbot_faqs        on public.chatbot_faqs;
--   create policy auth_all_chatbot_faqs        on public.chatbot_faqs        for all to authenticated using (true) with check (true);
--   alter policy admin_all_portfolio on public.portfolio_items to public using (auth.role() = 'authenticated') with check (auth.role() = 'authenticated');
--   alter policy admin_all_press     on public.press_releases  to public using (auth.role() = 'authenticated') with check (auth.role() = 'authenticated');
--   drop policy if exists brand_kits_admin_select    on public.brand_kits;
--   create policy brand_kits_authenticated_select    on public.brand_kits    for select to authenticated using (true);
--   drop policy if exists social_audits_admin_select on public.social_audits;
--   create policy social_audits_authenticated_select on public.social_audits for select to authenticated using (true);
--   commit;
-- (admin_all_portfolio / admin_all_press had no WITH CHECK before, so for ALL
--  commands Postgres used the USING expression for writes; the rollback's
--  explicit WITH CHECK is equivalent.)

begin;

-- Refuse to run on a database where is_admin() is still the old
-- "not a client and not an affiliate" rule: on that rule this migration would
-- change nothing for a fresh sign-up.
do $$
begin
  if to_regclass('public.app_admins') is null
     or pg_get_functiondef('public.is_admin()'::regprocedure) not like '%app_admins%' then
    raise exception 'apply 2026_12_06_app_admins_allowlist.sql first: is_admin() is not the app_admins allowlist';
  end if;
end $$;

-- read + write ALL -> admins only
drop policy if exists auth_all_settings  on public.admin_settings;
drop policy if exists admin_all_settings on public.admin_settings;
create policy admin_all_settings on public.admin_settings
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists auth_all_automation_triggers  on public.automation_triggers;
drop policy if exists admin_all_automation_triggers on public.automation_triggers;
create policy admin_all_automation_triggers on public.automation_triggers
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists auth_all_business_info  on public.business_info;
drop policy if exists admin_all_business_info on public.business_info;
create policy admin_all_business_info on public.business_info
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists auth_all_chatbot_faqs  on public.chatbot_faqs;
drop policy if exists admin_all_chatbot_faqs on public.chatbot_faqs;
create policy admin_all_chatbot_faqs on public.chatbot_faqs
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

alter policy admin_all_portfolio on public.portfolio_items
  to authenticated using (public.is_admin()) with check (public.is_admin());

alter policy admin_all_press on public.press_releases
  to authenticated using (public.is_admin()) with check (public.is_admin());

-- read ALL -> admins only (owners keep their own brand kits via
-- brand_kits_client_owner_select)
drop policy if exists brand_kits_authenticated_select on public.brand_kits;
drop policy if exists brand_kits_admin_select         on public.brand_kits;
create policy brand_kits_admin_select on public.brand_kits
  for select to authenticated using (public.is_admin());

drop policy if exists social_audits_authenticated_select on public.social_audits;
drop policy if exists social_audits_admin_select         on public.social_audits;
create policy social_audits_admin_select on public.social_audits
  for select to authenticated using (public.is_admin());

commit;
