-- Let the owner use the Command Center's Teams tab.
--
-- These three tables had row level security on but no rules, so nobody signed in could read
-- or save anything. They get the same owner-only rule as the other business tables.
-- Apply on its own; do NOT use `supabase db push`. Safe to run more than once.

begin;

drop policy if exists auth_teams on public.teams;
create policy auth_teams on public.teams for all to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));

drop policy if exists auth_agents on public.agents;
create policy auth_agents on public.agents for all to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));

drop policy if exists auth_outreach on public.outreach_log;
create policy auth_outreach on public.outreach_log for all to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));

commit;
