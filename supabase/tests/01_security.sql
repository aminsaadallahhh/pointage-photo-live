-- Roles, row level security and protected columns.
begin;
select plan(24);
select tests.fixture();

\set A  '''00000000-0000-0000-0000-00000000a001'''
\set H  '''00000000-0000-0000-0000-0000000000b1'''
\set SM '''00000000-0000-0000-0000-0000000000c1'''
\set TL '''00000000-0000-0000-0000-0000000000d1'''
\set E1 '''00000000-0000-0000-0000-0000000000e1'''
\set E2 '''00000000-0000-0000-0000-0000000000e2'''
\set S1 '''00000000-0000-0000-0000-0000000005a1'''

-- C2: an employee cannot make themselves admin, by any route
select throws_ok(format($$select tests.exec_as(%L, 'update public.profiles set role = ''admin'' where id = auth.uid()')$$, :E1),
  '42501', null, 'employee cannot change own role column');
select throws_ok(format($$select tests.exec_as(%L, 'insert into public.user_roles(user_id, role) values (auth.uid(), ''admin'')')$$, :E1),
  '42501', null, 'employee cannot grant themselves a role');
select lives_ok(format($$select tests.exec_as(%L, 'update public.profiles set full_name = ''Nouveau nom'' where id = auth.uid()')$$, :E1),
  'employee can still change own name');
select is((select role from public.profiles where id = :E1), 'agent', 'role unchanged after attempts');

-- Admin grants are restricted
select throws_ok(format($$select tests.exec_as(%L, 'insert into public.user_roles(user_id, role) values (''00000000-0000-0000-0000-0000000000e2'', ''admin'')')$$, :H),
  '42501', null, 'HR manager cannot grant admin');
select lives_ok(format($$select tests.exec_as(%L, 'insert into public.user_roles(user_id, role) values (''00000000-0000-0000-0000-0000000000e2'', ''admin'')')$$, :A),
  'super admin can grant admin');
select is((select role from public.profiles where id = :E2), 'admin', 'legacy profiles.role follows user_roles');
delete from public.user_roles where user_id = :E2 and role = 'admin';

-- Visibility by scope
select is(tests.count_as(:E1, 'select 1 from public.profiles'), 1::bigint, 'employee sees only own profile');
select is(tests.count_as(:TL, 'select 1 from public.profiles where id = ''00000000-0000-0000-0000-0000000000e1'''), 1::bigint, 'team leader sees team member');
select is(tests.count_as(:TL, 'select 1 from public.profiles where id = ''00000000-0000-0000-0000-0000000000e2'''), 0::bigint, 'team leader does not see other teams');
select is(tests.count_as(:SM, 'select 1 from public.profiles where id = ''00000000-0000-0000-0000-0000000000e1'''), 1::bigint, 'site manager sees worker assigned to site');
select is(tests.count_as(:SM, 'select 1 from public.profiles where id = ''00000000-0000-0000-0000-0000000000e2'''), 0::bigint, 'site manager does not see other sites');
select is(tests.count_as(:H, 'select 1 from public.profiles'), (select count(*) from public.profiles), 'HR sees everyone');
select throws_ok($$select tests.count_as(null, 'select 1 from public.profiles')$$, '42501', null, 'anonymous cannot read profiles');

-- Events are append-only and personal
select tests.punch_at(:E2, 'ENTRY', '2026-12-14 08:00');
select is(tests.count_as(:E1, 'select 1 from public.attendance_events where user_id = ''00000000-0000-0000-0000-0000000000e2'''), 0::bigint, 'employee cannot read others punches');
select throws_ok(format($$select tests.exec_as(%L, 'insert into public.attendance_events(user_id, event_type, photo_path) values (''00000000-0000-0000-0000-0000000000e2'', ''ENTRY'', ''x'')')$$, :E1),
  '42501', null, 'employee cannot punch for someone else');
select throws_ok(format($$select tests.exec_as(%L, 'insert into public.attendance_events(user_id, event_type, source, occurred_at) values (auth.uid(), ''ENTRY'', ''correction'', now() - interval ''3 hours'')')$$, :E1),
  '42501', null, 'employee cannot write a back-dated correction row');
select throws_ok(format($$select tests.exec_as(%L, 'update public.attendance_events set occurred_at = now() where user_id = ''00000000-0000-0000-0000-0000000000e2''')$$, :A),
  '42501', null, 'even an admin cannot edit a punch in place');
select throws_ok($$delete from public.attendance_events$$, '42501', null, 'punches cannot be deleted');

-- Photos: private per employee, visible to managers in scope
select tests.exec_as(:E1, $$select tests.photo(auth.uid())$$);
select is(tests.count_as(:E2, 'select 1 from storage.objects where name like ''00000000-0000-0000-0000-0000000000e1/%'''), 0::bigint, 'employee cannot see another employee photos');
select is(tests.count_as(:SM, 'select 1 from storage.objects where name like ''00000000-0000-0000-0000-0000000000e1/%'''), 1::bigint, 'site manager sees photos of assigned worker');

-- Audit log and schedules
select is(tests.count_as(:E1, 'select 1 from public.audit_log'), 0::bigint, 'employee cannot read the audit log');
select throws_ok(format($$select tests.exec_as(%L, 'insert into public.schedule_versions(user_id, effective_from, pattern) values (auth.uid(), current_date, ''{}'')')$$, :E1),
  '42501', null, 'employee cannot set own schedule');
select ok(tests.count_as(:H, 'select 1 from public.audit_log') > 0, 'HR can read the audit log');

select * from finish();
rollback;
