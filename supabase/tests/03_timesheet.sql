-- Calculation engine: every business rule from the brief, with expected minutes.
-- Plan used below: Mon-Fri 08:00-17:00 with a 60 min break = 480 scheduled minutes.
-- Default policy: 5 min tolerances, 35 h weekly overtime, travel counts as work.
begin;
select plan(43);
select tests.fixture();

create temp table u(k text primary key, id uuid);
insert into u values
  ('normal', tests.mk_user('normal@t')), ('late', tests.mk_user('late@t')), ('noexit', tests.mk_user('noexit@t')),
  ('noentry', tests.mk_user('noentry@t')), ('absent', tests.mk_user('absent@t')), ('leave', tests.mk_user('leave@t')),
  ('night', tests.mk_user('night@t')), ('dst', tests.mk_user('dst@t')), ('ot', tests.mk_user('ot@t')),
  ('mobile', tests.mk_user('mobile@t')), ('hol', tests.mk_user('hol@t')), ('change', tests.mk_user('change@t'));
create function pg_temp.u(k text) returns uuid language sql as $$ select id from u where u.k = $1 $$;
select tests.plan(id, '2026-01-01', '08:00', '17:00', 60) from u where k not in ('night','dst');
select tests.plan(pg_temp.u('night'), '2026-01-01', '22:00', '06:00', 0);
select tests.plan(pg_temp.u('dst'), '2026-01-01', '22:00', '06:00', 0, array[6]);

-- 1. Normal day
select tests.punch_at(pg_temp.u('normal'), 'ENTRY', '2026-12-07 08:00');
select tests.punch_at(pg_temp.u('normal'), 'BREAK_START', '2026-12-07 12:00');
select tests.punch_at(pg_temp.u('normal'), 'BREAK_END', '2026-12-07 13:00');
select tests.punch_at(pg_temp.u('normal'), 'EXIT', '2026-12-07 17:00');
select is(tests.day(pg_temp.u('normal'), '2026-12-07')->>'status', 'worked', 'normal: status');
select is((tests.day(pg_temp.u('normal'), '2026-12-07')->>'worked_min')::int, 480, 'normal: 480 worked');
select is((tests.day(pg_temp.u('normal'), '2026-12-07')->>'break_min')::int, 60, 'normal: 60 break');
select is((tests.day(pg_temp.u('normal'), '2026-12-07')->>'late_min')::int, 0, 'normal: not late');
select is((tests.day(pg_temp.u('normal'), '2026-12-07')->>'extra_min')::int, 0, 'normal: no extra');

-- 2. Late arrival, inside tolerance, early departure
select tests.punch_at(pg_temp.u('late'), 'ENTRY', '2026-12-07 08:20');
select tests.punch_at(pg_temp.u('late'), 'BREAK_START', '2026-12-07 12:00');
select tests.punch_at(pg_temp.u('late'), 'BREAK_END', '2026-12-07 12:30');
select tests.punch_at(pg_temp.u('late'), 'EXIT', '2026-12-07 16:30');
select tests.punch_at(pg_temp.u('late'), 'ENTRY', '2026-12-08 08:04');
select tests.punch_at(pg_temp.u('late'), 'BREAK_START', '2026-12-08 12:00');
select tests.punch_at(pg_temp.u('late'), 'BREAK_END', '2026-12-08 13:00');
select tests.punch_at(pg_temp.u('late'), 'EXIT', '2026-12-08 17:03');
select is((tests.day(pg_temp.u('late'), '2026-12-07')->>'late_min')::int, 20, 'late: 20 min');
select is((tests.day(pg_temp.u('late'), '2026-12-07')->>'early_leave_min')::int, 30, 'early departure: 30 min');
select is((tests.day(pg_temp.u('late'), '2026-12-08')->>'late_min')::int, 0, '4 min late is within the 5 min tolerance');
select is((tests.day(pg_temp.u('late'), '2026-12-07')->>'worked_min')::int, 460, 'late day worked = 8h10 - 30 min break');
select ok((tests.day(pg_temp.u('late'), '2026-12-07')->'flags') ? 'missed_hourly_check', 'hourly checks missing during the day are flagged');

-- 3. Missing clock-out, missing clock-in
select tests.punch_at(pg_temp.u('noexit'), 'ENTRY', '2026-12-07 08:00');
select is(tests.day(pg_temp.u('noexit'), '2026-12-07')->>'status', 'missing_punch', 'missing exit: status');
select is((tests.day(pg_temp.u('noexit'), '2026-12-07')->>'worked_min')::int, 0, 'missing exit: nothing confirmed');
select ok((tests.day(pg_temp.u('noexit'), '2026-12-07')->'flags') ? 'missing_exit', 'missing exit: flagged');
select tests.punch_at(pg_temp.u('noentry'), 'EXIT', '2026-12-07 17:00');
select is(tests.day(pg_temp.u('noentry'), '2026-12-07')->>'status', 'missing_punch', 'missing entry: status');
select ok((tests.day(pg_temp.u('noentry'), '2026-12-07')->'flags') ? 'missing_entry', 'missing entry: flagged');

-- 4. No record vs absence vs leave
select is(tests.day(pg_temp.u('absent'), '2026-12-07')->>'status', 'no_record', 'no punch on a work day is "no record", not "absent"');
select is(tests.day(pg_temp.u('absent'), '2026-12-12')->>'status', 'rest_day', 'Saturday without plan is a rest day');
select is(tests.day(pg_temp.u('absent'), '2026-12-21')->>'status', 'planned', 'future work day is planned');
select tests.exec_as('00000000-0000-0000-0000-0000000000b1',
  format('select public.classify_day(%L, ''2026-12-07'', ''absent_unjustified'', ''Pas de nouvelles'')', pg_temp.u('absent')));
select is(tests.day(pg_temp.u('absent'), '2026-12-07')->>'status', 'absent_unjustified', 'HR classification turns it into an absence');
insert into public.leave_requests(user_id, leave_type, start_date, end_date, status) values (pg_temp.u('leave'), 'CP', '2026-12-07', '2026-12-08', 'approved');
select is(tests.day(pg_temp.u('leave'), '2026-12-07')->>'status', 'leave', 'approved leave');
select is((tests.day(pg_temp.u('leave'), '2026-12-07')->>'leave_min')::int, 480, 'leave covers the scheduled minutes');

-- 5. Overnight shift and daylight saving
select tests.punch_at(pg_temp.u('night'), 'ENTRY', '2026-12-07 22:00');
select tests.punch_at(pg_temp.u('night'), 'EXIT', '2026-12-08 06:00');
select is((tests.day(pg_temp.u('night'), '2026-12-07')->>'worked_min')::int, 480, 'night shift counted on its start day');
select is((tests.day(pg_temp.u('night'), '2026-12-07')->>'night_min')::int, 480, 'night minutes 22:00-06:00');
select is((tests.day(pg_temp.u('night'), '2026-12-08')->>'shift_count')::int, 0, 'not double counted on the next day');
select tests.punch_at(pg_temp.u('dst'), 'ENTRY', '2026-10-24 22:00');
select tests.punch_at(pg_temp.u('dst'), 'EXIT', '2026-10-25 06:00');
select is((tests.day(pg_temp.u('dst'), '2026-10-24')->>'worked_min')::int, 540, 'autumn DST night lasts 9 h');
select is((tests.day(pg_temp.u('dst'), '2026-10-24')->>'scheduled_min')::int, 540, 'the plan follows the same clock change');
select tests.punch_at(pg_temp.u('dst'), 'ENTRY', '2026-03-28 22:00');
select tests.punch_at(pg_temp.u('dst'), 'EXIT', '2026-03-29 06:00');
select is((tests.day(pg_temp.u('dst'), '2026-03-28')->>'worked_min')::int, 420, 'spring DST night lasts 7 h');

-- 6. Weekend and holiday work, weekly overtime
select tests.punch_at(pg_temp.u('ot'), 'ENTRY', d || ' 08:00'), tests.punch_at(pg_temp.u('ot'), 'BREAK_START', d || ' 12:00'),
       tests.punch_at(pg_temp.u('ot'), 'BREAK_END', d || ' 13:00'), tests.punch_at(pg_temp.u('ot'), 'EXIT', d || ' 18:00')
  from unnest(array['2026-12-07','2026-12-08','2026-12-09','2026-12-10','2026-12-11']) d;
select tests.punch_at(pg_temp.u('ot'), 'ENTRY', '2026-12-12 09:00');
select tests.punch_at(pg_temp.u('ot'), 'EXIT', '2026-12-12 12:00');
select is(tests.day(pg_temp.u('ot'), '2026-12-12')->>'status', 'worked_rest_day', 'Saturday work recognised');
select is((tests.day(pg_temp.u('ot'), '2026-12-12')->>'extra_min')::int, 180, 'all Saturday minutes are extra');
select throws_like($$select public.get_period_summary('2026-12-07', '2026-12-13')$$, '%Non connecté%', 'reports require a signed-in user');
select is(tests.value_as('00000000-0000-0000-0000-0000000000b1',
  format($$select data->>'weekly_overtime_min' from public.get_period_summary('2026-12-07', '2026-12-13', %L)$$, pg_temp.u('ot')))::int,
  2880 - 2100, 'weekly overtime = 48 h worked - 35 h');
insert into public.holidays(day, name) values ('2026-11-11', 'Armistice');
select is(tests.day(pg_temp.u('hol'), '2026-11-11')->>'status', 'holiday', 'public holiday');
select is((tests.day(pg_temp.u('hol'), '2026-11-11')->>'scheduled_min')::int, 0, 'nothing expected on a holiday');
select tests.punch_at(pg_temp.u('hol'), 'ENTRY', '2026-11-11 08:00');
select tests.punch_at(pg_temp.u('hol'), 'EXIT', '2026-11-11 12:00');
select is(tests.day(pg_temp.u('hol'), '2026-11-11')->>'status', 'worked_holiday', 'holiday work recognised');

-- 7. Mobile worker: one shift, two sites, travel in between
select tests.punch_at(pg_temp.u('mobile'), 'ENTRY', '2026-12-07 08:00', '00000000-0000-0000-0000-0000000005a1');
select tests.punch_at(pg_temp.u('mobile'), 'TRAVEL_START', '2026-12-07 12:00');
select tests.punch_at(pg_temp.u('mobile'), 'SITE_CHANGE', '2026-12-07 12:30', '00000000-0000-0000-0000-0000000005a2');
select tests.punch_at(pg_temp.u('mobile'), 'EXIT', '2026-12-07 17:00');
select is((tests.day(pg_temp.u('mobile'), '2026-12-07')->>'shift_count')::int, 1, 'one shift across two sites');
select is((tests.day(pg_temp.u('mobile'), '2026-12-07')->>'travel_min')::int, 30, 'travel time separated');
select is((tests.day(pg_temp.u('mobile'), '2026-12-07')->>'worked_min')::int, 540, 'travel counted as work by policy');
select is(tests.day(pg_temp.u('mobile'), '2026-12-07')->'site_minutes',
  '{"00000000-0000-0000-0000-0000000005a1": 240, "00000000-0000-0000-0000-0000000005a2": 270}'::jsonb, 'minutes per site');
select ok((tests.day(pg_temp.u('mobile'), '2026-12-07')->'flags') ? 'break_too_short', 'no break after 6 h is flagged');

-- 8. Schedule change never rewrites the past
select throws_ok(format('select tests.exec_as(%L, %L)', '00000000-0000-0000-0000-0000000000b1',
  format('insert into public.schedule_versions(user_id, effective_from, pattern) values (%L, ''2026-12-01'', ''{"1":[]}'')', pg_temp.u('change'))),
  '42501', null, 'a past schedule cannot be changed');
select tests.exec_as('00000000-0000-0000-0000-0000000000b1',
  format('insert into public.schedule_versions(user_id, effective_from, pattern) values (%L, current_date, ''{"1":[{"start":"09:00","end":"16:00","break_min":0}],"2":[{"start":"09:00","end":"16:00","break_min":0}],"3":[{"start":"09:00","end":"16:00","break_min":0}],"4":[{"start":"09:00","end":"16:00","break_min":0}],"5":[{"start":"09:00","end":"16:00","break_min":0}]}'')', pg_temp.u('change')));
select is((tests.day(pg_temp.u('change'), '2026-12-07')->>'scheduled_min')::int, 480, 'past day keeps the old plan');
select is((tests.day(pg_temp.u('change'), '2026-12-21')->>'scheduled_min')::int, 420, 'future day uses the new plan');

-- 9. Reports use the same numbers as the day view
select is(tests.value_as('00000000-0000-0000-0000-0000000000b1',
  format($$select sum((data->>'worked_min')::int) from public.get_timesheet('2026-12-01', '2026-12-13', %L)$$, pg_temp.u('ot')))::int,
  tests.value_as('00000000-0000-0000-0000-0000000000b1',
  format($$select (data->>'worked_min')::int from public.get_period_summary('2026-12-01', '2026-12-13', %L)$$, pg_temp.u('ot')))::int,
  'summary total equals the sum of the days');

select * from finish();
rollback;
