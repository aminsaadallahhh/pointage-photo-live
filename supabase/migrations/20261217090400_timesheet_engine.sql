-- =============================================================================
-- 5/7  Timesheet engine: the ONLY place where working time is calculated.
-- Dashboards, employee profiles, reports and CSV exports all call
-- get_timesheet() / get_period_summary(), so numbers are identical everywhere.
-- Fixes audit finding C3 and business rules 1, 4, 5, 6, 7, 8.
--
-- Rules applied (all thresholds come from policy_settings()):
--  * A shift belongs to the local date of its start (night shifts, rule 4).
--  * Durations are real elapsed time between UTC instants, so a DST night
--    counts 7 h or 9 h when it really lasted 7 h or 9 h (rule 8).
--  * A shift without its ENTRY or EXIT counts 0 confirmed minutes and is
--    reported as "missing_punch" (rule 1). The unconfirmed time is shown apart.
--  * A scheduled day without any punch is "no_record", not "absent", until a
--    manager classifies it or leave covers it (rule 5).
--  * The plan of a past day comes from the schedule version that was valid on
--    that day (rule 7). Locked periods return their frozen snapshot.
-- =============================================================================

create or replace function private.minutes(a timestamptz, b timestamptz) returns numeric
language sql immutable as $$ select round(extract(epoch from (b - a)) / 60.0, 2) $$;

-- Overlap in minutes between [a,b) and the night window(s) of the local days it touches.
create or replace function private.night_minutes(a timestamptz, b timestamptz, tz text, ns time, ne time)
returns numeric language plpgsql immutable as $$
declare d date; w_start timestamptz; w_end timestamptz; total numeric := 0;
begin
  if b <= a then return 0; end if;
  for d in select generate_series((a at time zone tz)::date - 1, (b at time zone tz)::date, interval '1 day')::date loop
    w_start := (d + ns) at time zone tz;
    w_end := case when ne <= ns then ((d + 1) + ne) at time zone tz else (d + ne) at time zone tz end;
    if least(b, w_end) > greatest(a, w_start) then
      total := total + private.minutes(greatest(a, w_start), least(b, w_end));
    end if;
  end loop;
  return total;
end $$;

-- Planned shifts for one employee and one local day, as UTC intervals.
create or replace function private.planned_shifts(p_user uuid, p_day date)
returns table(start_at timestamptz, end_at timestamptz, break_min integer, site_id uuid)
language plpgsql stable security definer set search_path = '' as $$
declare tz text; items jsonb; it jsonb; s time; e time;
begin
  select coalesce(time_zone, 'Europe/Paris') into tz from public.profiles where id = p_user;
  select x.shifts into items from public.schedule_exceptions x where x.user_id = p_user and x.day = p_day;
  if items is null then
    select v.pattern -> extract(isodow from p_day)::int::text into items
      from public.schedule_versions v
     where v.user_id = p_user and v.effective_from <= p_day
     order by v.effective_from desc limit 1;
  end if;
  for it in select * from jsonb_array_elements(coalesce(items, '[]'::jsonb)) loop
    s := (it->>'start')::time; e := (it->>'end')::time;
    start_at := (p_day + s) at time zone tz;
    end_at := case when e <= s then ((p_day + 1) + e) at time zone tz else (p_day + e) at time zone tz end;
    break_min := coalesce((it->>'break_min')::int, 0);
    site_id := private.try_uuid(it->>'site_id');
    return next;
  end loop;
end $$;

create or replace function private.compute_day(p_user uuid, p_day date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  tz text;
  pol jsonb;
  snap jsonb;
  plan record;
  scheduled numeric := 0; plan_first timestamptz; plan_last timestamptz;
  hol record;
  lv record;
  leave_min numeric := 0; leave_worked_min numeric := 0;
  dec record;
  sh record; ev record;
  mode text; seg_start timestamptz; cur_site uuid;
  w numeric := 0; brk numeric := 0; trv numeric := 0; night numeric := 0; unconfirmed numeric := 0;
  sh_w numeric; sh_b numeric; sh_t numeric; sh_n numeric; sh_sites jsonb;
  site_min jsonb := '{}'::jsonb;
  first_in timestamptz; last_out timestamptz;
  n_shifts integer := 0; open_shift boolean := false; missing boolean := false;
  flags text[] := '{}';
  ns time; ne time;
  late numeric := 0; early numeric := 0; extra numeric; daily_ot numeric := 0;
  last_check timestamptz; check_interval integer; missed_checks integer := 0;
  worked numeric; status text; sites text[] := '{}';
  shift_end timestamptz;
  flag text;
begin
  -- Frozen period: return the snapshot taken when the period was locked.
  select s.data into snap from public.timesheet_snapshots s join public.period_locks l on l.id = s.lock_id
   where l.unlocked_at is null and s.user_id = p_user and s.day = p_day
   order by l.locked_at desc limit 1;
  if snap is not null then return snap || jsonb_build_object('locked', true); end if;

  select coalesce(time_zone, 'Europe/Paris') into tz from public.profiles where id = p_user;
  pol := private.policy_settings(p_user, p_day);
  ns := (pol->>'night_start')::time; ne := (pol->>'night_end')::time;

  -- Plan
  for plan in select * from private.planned_shifts(p_user, p_day) order by start_at loop
    scheduled := scheduled + greatest(0, private.minutes(plan.start_at, plan.end_at) - plan.break_min);
    plan_first := coalesce(plan_first, plan.start_at);
    plan_last := greatest(coalesce(plan_last, plan.end_at), plan.end_at);
  end loop;

  -- Holiday (company-wide or for a site the employee is assigned to)
  select h.* into hol from public.holidays h
   where h.day = p_day and (h.site_id is null or exists (
          select 1 from public.site_assignments a where a.user_id = p_user and a.site_id = h.site_id
             and a.valid_from <= p_day and (a.valid_to is null or a.valid_to >= p_day)))
   limit 1;
  if hol.id is not null then scheduled := 0; end if;

  -- Approved leave
  select l.*, t.counts_as_worked, t.paid into lv from public.leave_requests l join public.leave_types t on t.code = l.leave_type
   where l.user_id = p_user and l.status = 'approved' and p_day between l.start_date and l.end_date
   order by l.half_day nulls first limit 1;
  if lv.id is not null then
    leave_min := case when lv.half_day is not null then round(scheduled / 2, 2) else scheduled end;
    if lv.counts_as_worked then leave_worked_min := leave_min; end if;
  end if;

  select d.* into dec from public.day_decisions d where d.user_id = p_user and d.day = p_day;

  -- Actual time, shift by shift
  for sh in select * from public.shifts s where s.user_id = p_user and s.work_date = p_day order by s.started_at loop
    n_shifts := n_shifts + 1;
    sh_w := 0; sh_b := 0; sh_t := 0; sh_n := 0; sh_sites := '{}'::jsonb;
    mode := 'work'; seg_start := sh.started_at; cur_site := null; last_check := null;
    check_interval := null;

    for ev in select * from public.attendance_events e
               where e.shift_id = sh.id and e.voided_at is null order by e.occurred_at, e.created_at loop
      if cur_site is null then cur_site := ev.site_id; end if;
      foreach flag in array ev.flags loop
        if not flag = any(flags) then flags := array_append(flags, flag); end if;
      end loop;
      if ev.event_type in ('ENTRY','HOURLY') or (ev.event_type = 'EXIT') then
        check_interval := case when ev.site_id is null then 60
                               else (select hourly_check_min from public.sites where id = ev.site_id) end;
        if last_check is not null and check_interval is not null and mode in ('work','travel')
           and ev.occurred_at > last_check + make_interval(mins => check_interval + (pol->>'hourly_check_grace_min')::int) then
          missed_checks := missed_checks + 1;
        end if;
        if ev.event_type <> 'EXIT' then last_check := ev.occurred_at; end if;
      end if;
      if ev.event_type in ('BREAK_START','BREAK_END','TRAVEL_START','SITE_CHANGE','EXIT') then
        -- close the running segment
        if mode = 'work' then
          sh_w := sh_w + private.minutes(seg_start, ev.occurred_at);
          sh_n := sh_n + private.night_minutes(seg_start, ev.occurred_at, tz, ns, ne);
          sh_sites := jsonb_set(sh_sites, array[coalesce(cur_site::text, 'none')],
                        to_jsonb(coalesce((sh_sites->>coalesce(cur_site::text, 'none'))::numeric, 0) + private.minutes(seg_start, ev.occurred_at)));
        elsif mode = 'break' then
          sh_b := sh_b + private.minutes(seg_start, ev.occurred_at);
        elsif mode = 'travel' then
          sh_t := sh_t + private.minutes(seg_start, ev.occurred_at);
          if (pol->>'travel_counts_as_work')::boolean then
            sh_n := sh_n + private.night_minutes(seg_start, ev.occurred_at, tz, ns, ne);
          end if;
        end if;
        seg_start := ev.occurred_at;
        mode := case ev.event_type when 'BREAK_START' then 'break' when 'TRAVEL_START' then 'travel'
                                   when 'EXIT' then 'done' else 'work' end;
        if ev.event_type = 'SITE_CHANGE' then cur_site := ev.site_id; end if;
      end if;
    end loop;

    if sh.state in ('working','on_break','travelling')
       and now() < sh.started_at + make_interval(mins => (pol->>'missing_exit_after_min')::int) then
      -- running shift: provisional figures up to now
      open_shift := true;
      shift_end := now();
      if mode = 'work' then
        sh_w := sh_w + private.minutes(seg_start, shift_end);
        sh_n := sh_n + private.night_minutes(seg_start, shift_end, tz, ns, ne);
      elsif mode = 'break' then sh_b := sh_b + private.minutes(seg_start, shift_end);
      elsif mode = 'travel' then sh_t := sh_t + private.minutes(seg_start, shift_end);
      end if;
    elsif sh.state <> 'closed' or sh.start_event_id is null or sh.end_event_id is null then
      -- incomplete shift: nothing confirmed (rule 1)
      missing := true;
      unconfirmed := unconfirmed + sh_w + sh_t;
      if sh.start_event_id is null and not 'missing_entry' = any(flags) then flags := array_append(flags, 'missing_entry'); end if;
      if (sh.end_event_id is null) and not 'missing_exit' = any(flags) then flags := array_append(flags, 'missing_exit'); end if;
      continue;
    end if;

    w := w + sh_w; brk := brk + sh_b; trv := trv + sh_t; night := night + sh_n;
    site_min := (select coalesce(site_min, '{}'::jsonb) || coalesce(jsonb_object_agg(k, coalesce((site_min->>k)::numeric,0) + v::numeric), '{}'::jsonb)
                   from jsonb_each_text(sh_sites) as x(k, v));
    if sh.start_event_id is not null then
      first_in := least(coalesce(first_in, sh.started_at), sh.started_at);
    end if;
    if sh.ended_at is not null then
      last_out := greatest(coalesce(last_out, sh.ended_at), sh.ended_at);
    end if;
  end loop;

  if missed_checks > 0 then flags := array_append(flags, 'missed_hourly_check'); end if;

  worked := w + case when (pol->>'travel_counts_as_work')::boolean then trv else 0 end
              + case when (pol->>'break_paid')::boolean then brk else 0 end;

  -- Break compliance
  if w >= (pol->>'min_break_after_work_min')::numeric and brk < (pol->>'min_break_min')::numeric then
    flags := array_append(flags, 'break_too_short');
  end if;

  -- Late arrival / early departure against the plan (not on full-day leave)
  if plan_first is not null and first_in is not null and (lv.id is null or lv.half_day is not null) then
    if private.minutes(plan_first, first_in) > (pol->>'late_tolerance_min')::numeric then
      late := private.minutes(plan_first, first_in);
    end if;
  end if;
  if plan_last is not null and last_out is not null and not open_shift and (lv.id is null or lv.half_day is not null) then
    if private.minutes(last_out, plan_last) > (pol->>'early_leave_tolerance_min')::numeric then
      early := private.minutes(last_out, plan_last);
    end if;
  end if;

  extra := greatest(0, worked + leave_worked_min - scheduled);
  if pol->>'daily_overtime_after_min' is not null then
    daily_ot := greatest(0, worked - (pol->>'daily_overtime_after_min')::numeric);
  end if;

  status := case
    when open_shift then 'in_progress'
    when missing then 'missing_punch'
    when worked > 0 and hol.id is not null then 'worked_holiday'
    when worked > 0 and scheduled = 0 and lv.id is null then 'worked_rest_day'
    when worked > 0 then 'worked'
    when lv.id is not null then 'leave'
    when hol.id is not null then 'holiday'
    when scheduled > 0 and dec.id is not null then dec.status
    when scheduled > 0 and p_day >= (now() at time zone tz)::date then 'planned'
    when scheduled > 0 then 'no_record'
    when dec.id is not null then dec.status
    else 'rest_day'
  end;

  select coalesce(array_agg(s.name order by s.name), '{}') into sites
    from public.sites s where s.id::text in (select jsonb_object_keys(site_min));

  return jsonb_build_object(
    'user_id', p_user, 'day', p_day, 'status', status,
    'scheduled_min', round(scheduled), 'worked_min', round(worked), 'work_min', round(w),
    'break_min', round(brk), 'travel_min', round(trv), 'night_min', round(night),
    'unconfirmed_min', round(unconfirmed),
    'leave_min', round(leave_min), 'leave_type', lv.leave_type, 'leave_half_day', lv.half_day,
    'holiday', hol.id is not null, 'holiday_name', hol.name,
    'late_min', round(late), 'early_leave_min', round(early),
    'extra_min', round(extra), 'daily_overtime_min', round(daily_ot),
    'first_in', first_in, 'last_out', last_out, 'planned_start', plan_first, 'planned_end', plan_last,
    'shift_count', n_shifts, 'open_shift', open_shift, 'missed_checks', missed_checks,
    'site_minutes', site_min, 'sites', to_jsonb(sites),
    'flags', to_jsonb(flags), 'decision', dec.status, 'decision_version', dec.version,
    'locked', false);
end $$;

-- ---------------------------------------------------------------- public API
create or replace function public.get_timesheet(p_from date, p_to date, p_user uuid default null)
returns table(user_id uuid, day date, data jsonb)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Non connecté.' using errcode = '42501'; end if;
  if p_to < p_from or p_to - p_from > 92 then
    raise exception 'Période invalide (93 jours maximum).';
  end if;
  return query
    select p.id, d::date, private.compute_day(p.id, d::date)
      from public.profiles p
      cross join generate_series(p_from, p_to, interval '1 day') d
     where (p_user is null or p.id = p_user)
       and (p.active or p.id = p_user)
       and private.can_view_employee(p.id)
     order by p.id, d;
end $$;

-- Totals per employee. Weekly overtime is computed on full ISO weeks (Mon-Sun)
-- and reported in the period that contains the week's Sunday.
create or replace function public.get_period_summary(p_from date, p_to date, p_user uuid default null)
returns table(user_id uuid, data jsonb)
language plpgsql stable security definer set search_path = '' as $$
declare wk_from date := p_from - ((extract(isodow from p_from)::int) - 1);
begin
  if auth.uid() is null then raise exception 'Non connecté.' using errcode = '42501'; end if;
  if p_to < p_from or p_to - p_from > 92 then raise exception 'Période invalide (93 jours maximum).'; end if;
  return query
  with days as (
    select t.user_id, t.day, t.data from public.get_timesheet(wk_from, p_to + (7 - extract(isodow from p_to)::int), p_user) t
  ), weeks as (
    select d.user_id, date_trunc('week', d.day)::date as wk,
           sum((d.data->>'worked_min')::numeric
               + case when (private.policy_settings(d.user_id, d.day)->>'count_leave_toward_overtime')::boolean
                      then (d.data->>'leave_min')::numeric else 0 end) as wk_worked
      from days d group by 1, 2
  ), wot as (
    select w.user_id,
           sum(greatest(0, w.wk_worked - (private.policy_settings(w.user_id, w.wk + 6)->>'weekly_overtime_after_min')::numeric)) as weekly_ot
      from weeks w where w.wk + 6 between p_from and p_to group by 1
  ), inrange as (
    select * from days d where d.day between p_from and p_to
  )
  select r.user_id, jsonb_build_object(
      'scheduled_min', sum((r.data->>'scheduled_min')::numeric),
      'worked_min', sum((r.data->>'worked_min')::numeric),
      'break_min', sum((r.data->>'break_min')::numeric),
      'travel_min', sum((r.data->>'travel_min')::numeric),
      'night_min', sum((r.data->>'night_min')::numeric),
      'leave_min', sum((r.data->>'leave_min')::numeric),
      'extra_min', sum((r.data->>'extra_min')::numeric),
      'daily_overtime_min', sum((r.data->>'daily_overtime_min')::numeric),
      'weekly_overtime_min', coalesce(max(o.weekly_ot), 0),
      'unconfirmed_min', sum((r.data->>'unconfirmed_min')::numeric),
      'late_count', count(*) filter (where (r.data->>'late_min')::numeric > 0),
      'late_min', sum((r.data->>'late_min')::numeric),
      'early_leave_count', count(*) filter (where (r.data->>'early_leave_min')::numeric > 0),
      'early_leave_min', sum((r.data->>'early_leave_min')::numeric),
      'days_worked', count(*) filter (where r.data->>'status' in ('worked','worked_holiday','worked_rest_day','in_progress')),
      'days_scheduled', count(*) filter (where (r.data->>'scheduled_min')::numeric > 0),
      'days_no_record', count(*) filter (where r.data->>'status' = 'no_record'),
      'days_absent_unjustified', count(*) filter (where r.data->>'status' = 'absent_unjustified'),
      'days_absent_justified', count(*) filter (where r.data->>'status' = 'absent_justified'),
      'days_leave', count(*) filter (where r.data->>'status' = 'leave'),
      'days_missing_punch', count(*) filter (where r.data->>'status' = 'missing_punch'),
      'days_flagged', count(*) filter (where jsonb_array_length(r.data->'flags') > 0),
      'absence_rate', round(100.0 * count(*) filter (where r.data->>'status' in ('absent_unjustified','absent_justified','no_record'))
                        / nullif(count(*) filter (where (r.data->>'scheduled_min')::numeric > 0 or r.data->>'status' = 'leave'), 0), 1)
    )
    from inrange r left join wot o on o.user_id = r.user_id
   group by r.user_id;
end $$;

-- Freeze a payroll period: later corrections are refused and reports return the snapshot.
create or replace function public.lock_period(p_start date, p_end date) returns public.period_locks
language plpgsql security definer set search_path = '' as $$
declare
  prev_trust text; l public.period_locks;
begin
  prev_trust := private.trust();
  if not private.is_company_wide() then raise exception 'Action réservée aux RH et administrateurs.' using errcode = '42501'; end if;
  if p_end < p_start or p_end >= (now() at time zone 'Europe/Paris')::date then
    raise exception 'Seule une période passée peut être clôturée.';
  end if;
  if exists (select 1 from public.period_locks where unlocked_at is null
              and daterange(period_start, period_end, '[]') && daterange(p_start, p_end, '[]')) then
    raise exception 'Cette période chevauche une période déjà clôturée.';
  end if;
  insert into public.period_locks(period_start, period_end, locked_by) values (p_start, p_end, auth.uid()) returning * into l;
  insert into public.timesheet_snapshots(lock_id, user_id, day, data)
  select l.id, p.id, d::date, private.compute_day(p.id, d::date)
    from public.profiles p cross join generate_series(p_start, p_end, interval '1 day') d;
  perform private.untrust(prev_trust);
  return l;
end $$;

create or replace function public.unlock_period(p_lock uuid) returns public.period_locks
language plpgsql security definer set search_path = '' as $$
declare
  prev_trust text; l public.period_locks;
begin
  prev_trust := private.trust();
  if not private.has_role(array['super_admin']) then raise exception 'Action réservée au super administrateur.' using errcode = '42501'; end if;
  update public.period_locks set unlocked_at = now(), unlocked_by = auth.uid() where id = p_lock and unlocked_at is null returning * into l;
  if not found then raise exception 'Clôture introuvable ou déjà levée.'; end if;
  perform private.untrust(prev_trust);
  return l;
end $$;
