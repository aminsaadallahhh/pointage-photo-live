-- Corrections, approvals, concurrent edits, period locks, leave, alerts, legacy history.
begin;
select plan(24);
select tests.fixture();

\set A  '''00000000-0000-0000-0000-00000000a001'''
\set H  '''00000000-0000-0000-0000-0000000000b1'''
\set TL '''00000000-0000-0000-0000-0000000000d1'''
\set E1 '''00000000-0000-0000-0000-0000000000e1'''
\set L  '''00000000-0000-0000-0000-00000000e001'''

select tests.plan(:E1::uuid, '2026-01-01', '08:00', '17:00', 60);
select tests.punch_at(:E1, 'ENTRY', '2026-12-07 08:00');

-- Employee asks to add the forgotten exit
select lives_ok(format($$select tests.exec_as(%L, 'insert into public.correction_requests(user_id, kind, event_type, proposed_time, reason)
  values (auth.uid(), ''add'', ''EXIT'', ''2026-12-07 17:00 Europe/Paris'', ''Oubli de pointage, parti à 17h'')')$$, :E1), 'employee requests a correction');
create temp table c as select id, version from public.correction_requests where user_id = :E1;
grant select on c to authenticated;
select throws_ok(format($$select tests.exec_as(%L, 'select public.decide_correction((select id from c), true, 1)')$$, :E1),
  '42501', null, 'employee cannot approve their own request');
select throws_ok(format($$select tests.exec_as(%L, 'select public.decide_correction((select id from c), true, 1)')$$, :TL),
  '42501', null, 'team leader cannot approve when the policy does not allow it');
select tests.exec_as(:H, $$update public.correction_requests set status = 'approved'$$);
select is((select status from public.correction_requests where id = (select id from c)), 'pending', 'status cannot be edited directly');

-- Two administrators decide at the same time: the second one is refused
select lives_ok(format($$select tests.exec_as(%L, 'select public.decide_correction((select id from c), true, 1, ''OK'')')$$, :H), 'HR approves');
select throws_ok(format($$select tests.exec_as(%L, 'select public.decide_correction((select id from c), false, 1, ''Non'')')$$, :A),
  'PT409', null, 'second decision on a stale version is refused');
select is((select status from public.correction_requests where id = (select id from c)), 'approved', 'first decision kept');
select is(tests.day(:E1, '2026-12-07')->>'status', 'worked', 'day becomes complete after correction');
select is((tests.day(:E1, '2026-12-07')->>'worked_min')::int, 540, 'worked minutes after correction (no break punched)');
select is((select count(*) from public.attendance_events where user_id = :E1 and source = 'correction' and note <> 'test'), 1::bigint,
  'correction stored as a new row');
select ok(exists(select 1 from public.audit_log where table_name = 'correction_requests' and actor = :H::uuid and action = 'UPDATE'),
  'decision is in the audit log with its author');

-- Retime: original kept, voided, replacement linked
select tests.exec_as(:E1, $$insert into public.correction_requests(user_id, kind, target_event_id, proposed_time, reason)
  select auth.uid(), 'retime', id, '2026-12-07 07:55 Europe/Paris', 'Badge oublié, arrivé à 7h55' from public.attendance_events
   where user_id = auth.uid() and event_type = 'ENTRY'$$);
select tests.exec_as(:H, $$select public.decide_correction(id, true, version) from public.correction_requests where kind = 'retime'$$);
select is((select count(*) from public.attendance_events where user_id = :E1 and event_type = 'ENTRY'), 2::bigint, 'original entry still stored');
select is((select count(*) from public.attendance_events where user_id = :E1 and event_type = 'ENTRY' and voided_at is not null), 1::bigint, 'original entry voided');
select is((tests.day(:E1, '2026-12-07')->>'worked_min')::int, 545, 'calculation uses the corrected time');

-- Period lock freezes the numbers
select tests.exec_as(:H, $$select public.lock_period('2026-12-01', '2026-12-07')$$);
select is((tests.day(:E1, '2026-12-07')->>'locked')::boolean, true, 'locked day served from the snapshot');
select throws_like(format('select tests.exec_as(%L, %L)', :H, format('select public.classify_day(%L, ''2026-12-07'', ''absent_justified'')', :E1)),
  '%clôturée%', 'no change inside a locked period');
select throws_ok(format($$select tests.exec_as(%L, 'select public.unlock_period(id) from public.period_locks')$$, :H),
  '42501', null, 'only a super admin can reopen a period');

-- Leave requests
select lives_ok(format($$select tests.exec_as(%L, 'insert into public.leave_requests(user_id, leave_type, start_date, end_date) values (auth.uid(), ''CP'', ''2026-12-21'', ''2026-12-23'')')$$, :E1),
  'employee requests leave');
select throws_like(format($$select tests.exec_as(%L, 'insert into public.leave_requests(user_id, leave_type, start_date, end_date) values (auth.uid(), ''RTT'', ''2026-12-22'', ''2026-12-22'')')$$, :E1),
  '%existe déjà%', 'overlapping leave refused');
select tests.exec_as(:H, $$select public.decide_leave(id, true, version) from public.leave_requests where start_date = '2026-12-21'$$);
select is(tests.day(:E1, '2026-12-22')->>'status', 'leave', 'approved leave appears in the timesheet');

-- Alerts are produced on the server
select tests.punch_at(:E1, 'ENTRY', '2026-12-15 08:00');
select ok(private.scan_alerts() >= 1, 'scan creates alerts');
select ok(exists(select 1 from public.alerts where user_id = :E1::uuid and kind = 'missing_exit'), 'missing clock-out alert');

-- Legacy history survived the migration
select is((select count(*) from public.attendance_events where user_id = :L and source = 'legacy'), 6::bigint, 'legacy rows kept');
select is(tests.day(:L, '2026-12-01')->>'worked_min', '540', 'legacy shift is calculated');

select * from finish();
rollback;
