-- =============================================================================
-- 7/7  Server-side alerts (no longer dependent on an open browser).
-- Fixes audit findings H2 (detection) and M2 (missed hourly checks visible).
-- Requires the pg_cron extension (Database > Extensions in Supabase). If it is
-- not enabled, the scan can be run by hand: select private.scan_alerts();
-- =============================================================================

create table if not exists public.alerts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('missing_exit','hourly_check_overdue')),
  shift_id uuid references public.shifts(id) on delete cascade,
  dedupe_key text not null unique,
  message text not null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references public.profiles(id)
);
create index if not exists alerts_open_idx on public.alerts(created_at desc) where resolved_at is null;
alter table public.alerts enable row level security;
revoke all on public.alerts from anon;
revoke insert, update, delete, truncate on public.alerts from authenticated;
drop policy if exists alerts_read on public.alerts;
create policy alerts_read on public.alerts for select to authenticated using (private.can_view_employee(user_id));

create or replace function private.scan_alerts() returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer := 0; k integer;
begin
  -- Shifts still open after the policy threshold (never closed automatically).
  insert into public.alerts(user_id, kind, shift_id, dedupe_key, message)
  select s.user_id, 'missing_exit', s.id, 'missing_exit:' || s.id,
         format('Sortie non pointée depuis le %s.', to_char(s.started_at at time zone p.time_zone, 'DD/MM/YYYY HH24:MI'))
    from public.shifts s join public.profiles p on p.id = s.user_id
   where s.state in ('working','on_break','travelling')
     and now() > s.started_at + make_interval(mins => (private.policy_settings(s.user_id, s.work_date)->>'missing_exit_after_min')::int)
  on conflict (dedupe_key) do nothing;
  get diagnostics k = row_count; n := n + k;

  -- Hourly photo checks overdue on running shifts.
  insert into public.alerts(user_id, kind, shift_id, dedupe_key, message)
  select x.user_id, 'hourly_check_overdue', x.shift_id, 'hourly:' || x.shift_id || ':' || x.last_check,
         'Contrôle photo horaire non effectué.'
    from (
      select s.user_id, s.id as shift_id, max(e.occurred_at) as last_check,
             coalesce(st.hourly_check_min, case when s.site_id is null then 60 end) as every_min,
             (private.policy_settings(s.user_id, s.work_date)->>'hourly_check_grace_min')::int as grace
        from public.shifts s
        join public.attendance_events e on e.shift_id = s.id and e.event_type in ('ENTRY','HOURLY') and e.voided_at is null
        left join public.sites st on st.id = s.site_id
       where s.state = 'working'
       group by s.user_id, s.id, st.hourly_check_min, s.site_id, s.work_date
    ) x
   where x.every_min is not null and now() > x.last_check + make_interval(mins => x.every_min + x.grace)
  on conflict (dedupe_key) do nothing;
  get diagnostics k = row_count; n := n + k;

  -- Close alerts that no longer apply.
  update public.alerts a set resolved_at = now()
   where a.resolved_at is null and a.kind = 'missing_exit'
     and exists (select 1 from public.shifts s where s.id = a.shift_id and s.state in ('closed','abandoned'));
  return n;
end $$;

create or replace function public.resolve_alert(p_id uuid) returns public.alerts
language plpgsql security definer set search_path = '' as $$
declare
  prev_trust text; a public.alerts;
begin
  prev_trust := private.trust();
  select * into a from public.alerts where id = p_id;
  if not found or not private.manages_employee(a.user_id) then
    raise exception 'Alerte introuvable.' using errcode = '42501';
  end if;
  update public.alerts set resolved_at = now(), resolved_by = auth.uid() where id = p_id returning * into a;
  perform private.untrust(prev_trust);
  return a;
end $$;
revoke all on function public.resolve_alert(uuid) from public, anon;
grant execute on function public.resolve_alert(uuid) to authenticated;
revoke all on function private.scan_alerts() from public, authenticated;

do $$ begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    perform cron.schedule('pointage-scan-alerts', '*/10 * * * *', 'select private.scan_alerts()');
  else
    raise notice 'pg_cron not available: schedule private.scan_alerts() another way.';
  end if;
end $$;
