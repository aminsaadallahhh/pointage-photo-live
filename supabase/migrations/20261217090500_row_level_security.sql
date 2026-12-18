-- =============================================================================
-- 6/7  Row level security for every table, and privileges.
-- Fixes audit findings C2, H8, M10.
--
-- IMPORTANT: the existing policies on profiles, attendance_events and on the
-- attendance-photos storage bucket are DROPPED and replaced by the reviewed set
-- below, because their content was not available for review. Compare with the
-- real supabase/schema.sql before running this in production.
-- =============================================================================

-- ---------------------------------------------------------------- drop unreviewed policies
do $$
declare p record;
begin
  for p in select schemaname, tablename, policyname from pg_policies
            where schemaname = 'public' and tablename in ('profiles','attendance_events') loop
    execute format('drop policy %I on %I.%I', p.policyname, p.schemaname, p.tablename);
  end loop;
  for p in select schemaname, tablename, policyname from pg_policies
            where schemaname = 'storage' and tablename = 'objects'
              and (coalesce(qual, '') || coalesce(with_check, '')) ilike '%attendance-photos%' loop
    execute format('drop policy %I on %I.%I', p.policyname, p.schemaname, p.tablename);
  end loop;
end $$;

-- ---------------------------------------------------------------- enable RLS everywhere
do $$
declare t text;
begin
  foreach t in array array['profiles','user_roles','departments','teams','sites','site_assignments','policies',
                           'policy_versions','schedule_templates','schedule_versions','schedule_exceptions','holidays',
                           'attendance_events','shifts','leave_types','leave_requests','correction_requests',
                           'day_decisions','period_locks','timesheet_snapshots','audit_log'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- profiles
drop policy if exists profiles_read on public.profiles;
create policy profiles_read on public.profiles for select to authenticated
  using (private.can_view_employee(id));
drop policy if exists profiles_update on public.profiles;
create policy profiles_update on public.profiles for update to authenticated
  using (id = auth.uid() or private.is_admin()) with check (id = auth.uid() or private.is_admin());
drop policy if exists profiles_insert on public.profiles;
create policy profiles_insert on public.profiles for insert to authenticated
  with check (private.is_admin());

-- ---------------------------------------------------------------- roles
drop policy if exists user_roles_read on public.user_roles;
create policy user_roles_read on public.user_roles for select to authenticated
  using (user_id = auth.uid() or private.is_admin() or private.manages_employee(user_id));
drop policy if exists user_roles_write on public.user_roles;
create policy user_roles_write on public.user_roles for all to authenticated
  using (private.is_admin()) with check (private.is_admin());

-- ---------------------------------------------------------------- reference data
drop policy if exists departments_read on public.departments;
create policy departments_read on public.departments for select to authenticated using (true);
drop policy if exists departments_write on public.departments;
create policy departments_write on public.departments for all to authenticated using (private.is_admin()) with check (private.is_admin());
drop policy if exists teams_read on public.teams;
create policy teams_read on public.teams for select to authenticated using (true);
drop policy if exists teams_write on public.teams;
create policy teams_write on public.teams for all to authenticated using (private.is_admin()) with check (private.is_admin());
drop policy if exists leave_types_read on public.leave_types;
create policy leave_types_read on public.leave_types for select to authenticated using (true);
drop policy if exists leave_types_write on public.leave_types;
create policy leave_types_write on public.leave_types for all to authenticated
  using (private.is_company_wide()) with check (private.is_company_wide());
drop policy if exists holidays_read on public.holidays;
create policy holidays_read on public.holidays for select to authenticated using (true);
drop policy if exists holidays_write on public.holidays;
create policy holidays_write on public.holidays for all to authenticated
  using (private.is_company_wide()) with check (private.is_company_wide());
drop policy if exists policies_read on public.policies;
create policy policies_read on public.policies for select to authenticated using (true);
drop policy if exists policies_write on public.policies;
create policy policies_write on public.policies for all to authenticated using (private.is_admin()) with check (private.is_admin());
drop policy if exists policy_versions_read on public.policy_versions;
create policy policy_versions_read on public.policy_versions for select to authenticated using (true);
drop policy if exists policy_versions_write on public.policy_versions;
create policy policy_versions_write on public.policy_versions for all to authenticated
  using (private.is_admin()) with check (private.is_admin());
drop policy if exists schedule_templates_read on public.schedule_templates;
create policy schedule_templates_read on public.schedule_templates for select to authenticated using (true);
drop policy if exists schedule_templates_write on public.schedule_templates;
create policy schedule_templates_write on public.schedule_templates for all to authenticated
  using (private.is_company_wide()) with check (private.is_company_wide());

-- ---------------------------------------------------------------- sites
drop policy if exists sites_read on public.sites;
create policy sites_read on public.sites for select to authenticated
  using (private.manages_site(id) or private.has_role(array['hr_manager','team_leader'])
         or exists (select 1 from public.site_assignments a where a.site_id = sites.id and a.user_id = auth.uid()
                     and (a.valid_to is null or a.valid_to >= current_date)));
drop policy if exists sites_write on public.sites;
create policy sites_write on public.sites for all to authenticated using (private.is_admin()) with check (private.is_admin());

drop policy if exists site_assignments_read on public.site_assignments;
create policy site_assignments_read on public.site_assignments for select to authenticated
  using (private.can_view_employee(user_id) or private.manages_site(site_id));
drop policy if exists site_assignments_write on public.site_assignments;
create policy site_assignments_write on public.site_assignments for all to authenticated
  using (private.is_company_wide() or (private.manages_site(site_id) and user_id <> auth.uid()))
  with check (private.is_company_wide() or (private.manages_site(site_id) and user_id <> auth.uid()));

-- ---------------------------------------------------------------- schedules
drop policy if exists schedule_versions_read on public.schedule_versions;
create policy schedule_versions_read on public.schedule_versions for select to authenticated
  using (private.can_view_employee(user_id));
drop policy if exists schedule_versions_write on public.schedule_versions;
create policy schedule_versions_write on public.schedule_versions for all to authenticated
  using (private.is_admin() or private.can_approve_for(user_id))
  with check (private.is_admin() or private.can_approve_for(user_id));
drop policy if exists schedule_exceptions_read on public.schedule_exceptions;
create policy schedule_exceptions_read on public.schedule_exceptions for select to authenticated
  using (private.can_view_employee(user_id));
drop policy if exists schedule_exceptions_write on public.schedule_exceptions;
create policy schedule_exceptions_write on public.schedule_exceptions for all to authenticated
  using (private.is_admin() or private.can_approve_for(user_id))
  with check (private.is_admin() or private.can_approve_for(user_id));

-- ---------------------------------------------------------------- attendance
drop policy if exists attendance_events_read on public.attendance_events;
create policy attendance_events_read on public.attendance_events for select to authenticated
  using (private.can_view_employee(user_id));
drop policy if exists attendance_events_insert on public.attendance_events;
create policy attendance_events_insert on public.attendance_events for insert to authenticated
  with check (user_id = auth.uid());
revoke update, delete, truncate on public.attendance_events from authenticated;

drop policy if exists shifts_read on public.shifts;
create policy shifts_read on public.shifts for select to authenticated using (private.can_view_employee(user_id));
revoke insert, update, delete, truncate on public.shifts from authenticated;

-- ---------------------------------------------------------------- requests and decisions
drop policy if exists leave_requests_read on public.leave_requests;
create policy leave_requests_read on public.leave_requests for select to authenticated using (private.can_view_employee(user_id));
drop policy if exists leave_requests_insert on public.leave_requests;
create policy leave_requests_insert on public.leave_requests for insert to authenticated
  with check (user_id = auth.uid() or private.manages_employee(user_id));
drop policy if exists correction_requests_read on public.correction_requests;
create policy correction_requests_read on public.correction_requests for select to authenticated using (private.can_view_employee(user_id));
drop policy if exists correction_requests_insert on public.correction_requests;
create policy correction_requests_insert on public.correction_requests for insert to authenticated
  with check (user_id = auth.uid() or private.manages_employee(user_id));
drop policy if exists day_decisions_read on public.day_decisions;
create policy day_decisions_read on public.day_decisions for select to authenticated using (private.can_view_employee(user_id));
drop policy if exists period_locks_read on public.period_locks;
create policy period_locks_read on public.period_locks for select to authenticated using (true);
drop policy if exists timesheet_snapshots_read on public.timesheet_snapshots;
create policy timesheet_snapshots_read on public.timesheet_snapshots for select to authenticated using (private.can_view_employee(user_id));
drop policy if exists audit_log_read on public.audit_log;
create policy audit_log_read on public.audit_log for select to authenticated using (private.is_company_wide());
revoke insert, update, delete, truncate on public.audit_log from authenticated;

-- ---------------------------------------------------------------- storage: attendance photos
drop policy if exists attendance_photos_insert on storage.objects;
create policy attendance_photos_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'attendance-photos' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists attendance_photos_read on storage.objects;
create policy attendance_photos_read on storage.objects for select to authenticated
  using (bucket_id = 'attendance-photos' and private.can_view_employee(private.try_uuid((storage.foldername(name))[1])));
-- Lets the app remove a photo whose punch was refused (no orphan files). Never a used photo.
drop policy if exists attendance_photos_delete_orphan on storage.objects;
create policy attendance_photos_delete_orphan on storage.objects for delete to authenticated
  using (bucket_id = 'attendance-photos' and (storage.foldername(name))[1] = auth.uid()::text
         and created_at > now() - interval '15 minutes'
         and not exists (select 1 from public.attendance_events e where e.photo_path = name));

-- ---------------------------------------------------------------- function privileges
revoke all on all functions in schema private from public;
grant execute on all functions in schema private to authenticated, service_role;

do $$
declare f text;
begin
  foreach f in array array['clock_event(text,text,uuid,double precision,double precision,double precision,timestamp with time zone,boolean,uuid,text)',
                           'my_clock_state()','decide_leave(uuid,boolean,integer,text)','cancel_leave(uuid,integer)',
                           'decide_correction(uuid,boolean,integer,text)','classify_day(uuid,date,text,text,integer)',
                           'get_timesheet(date,date,uuid)','get_period_summary(date,date,uuid)',
                           'lock_period(date,date)','unlock_period(uuid)','policy_defaults()'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
-- Legacy helper exposed in public by the original schema; not callable through the API.
revoke all on function public.handle_new_user() from public, anon, authenticated;

-- ---------------------------------------------------------------- convenience view for lists
create or replace view public.employee_directory with (security_invoker = true) as
select p.id, p.full_name, p.email, p.employee_number, p.active, p.time_zone,
       p.department_id, d.name as department_name, p.team_id, t.name as team_name, p.policy_id,
       coalesce((select array_agg(r.role order by r.role) from public.user_roles r where r.user_id = p.id), '{}') as roles
  from public.profiles p
  left join public.departments d on d.id = p.department_id
  left join public.teams t on t.id = p.team_id;
revoke all on public.employee_directory from anon;
grant select on public.employee_directory to authenticated;
