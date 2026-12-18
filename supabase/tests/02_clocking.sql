-- Live punch path: sequence, duplicates, photo proof, geofence, offline, idempotency.
begin;
select plan(30);
select tests.fixture();

\set E1 '''00000000-0000-0000-0000-0000000000e1'''
\set E2 '''00000000-0000-0000-0000-0000000000e2'''
\set R  '''00000000-0000-0000-0000-0000000000e3'''
\set S1 '''00000000-0000-0000-0000-0000000005a1'''
\set S2 '''00000000-0000-0000-0000-0000000005a2'''
\set REM '''00000000-0000-0000-0000-0000000005a3'''

-- helper: clock as E1 at site S1, inside the zone, with a fresh photo
create function pg_temp.clock(p_user text, p_type text, p_site text default null, p_lat float8 default null, p_lng float8 default null,
                              p_acc float8 default 10, p_photo boolean default true, p_extra text default '')
returns text language plpgsql as $$
begin
  return tests.value_as(p_user, format(
    'select public.clock_event(%L, %s, %s, %s, %s, %s %s)::text',
    p_type,
    case when p_photo then 'tests.photo(auth.uid())' else 'null' end,
    coalesce(quote_literal(p_site) || '::uuid', 'null'),
    coalesce(p_lat::text, 'null'), coalesce(p_lng::text, 'null'), coalesce(p_acc::text, 'null'), p_extra));
end $$;

-- Normal entry
select lives_ok(format($$select pg_temp.clock(%L, 'ENTRY', %L, 48.8566, 2.3522)$$, :E1, :S1), 'entry at the site');
select is((select state from public.shifts where user_id = :E1), 'working', 'shift is open');
select is((select geofence_status from public.attendance_events where user_id = :E1 and event_type = 'ENTRY'), 'inside', 'inside the geofence');
select is((select created_at = now() and occurred_at = now() from public.attendance_events where user_id = :E1 and event_type = 'ENTRY'), true, 'server sets the time');

-- Duplicates and impossible sequences
select throws_like(format($$select pg_temp.clock(%L, 'ENTRY', %L, 48.8566, 2.3522)$$, :E1, :S1), '%déjà pointé%', 'second entry refused');
select throws_like(format($$select pg_temp.clock(%L, 'EXIT', %L, 48.8566, 2.3522)$$, :E2, :S2), '%Aucune entrée active%', 'exit before entry refused');
select throws_like(format($$select pg_temp.clock(%L, 'BREAK_END', null, null, null, null, false)$$, :E1), '%Aucune pause%', 'break end without break refused');
select lives_ok(format($$select pg_temp.clock(%L, 'BREAK_START', null, null, null, null, false)$$, :E1), 'break start');
select throws_like(format($$select pg_temp.clock(%L, 'BREAK_START', null, null, null, null, false)$$, :E1), '%en pause%', 'second break start refused');
select lives_ok(format($$select pg_temp.clock(%L, 'BREAK_END', null, null, null, null, false)$$, :E1), 'break end');
select throws_like(format($$select pg_temp.clock(%L, 'HOURLY')$$, :E1), '%pas encore due%', 'hourly check refused before the interval');
select is((select count(*) from public.shifts where user_id = :E1), 1::bigint, 'still exactly one shift');

-- Photo proof
select throws_like(format($$select pg_temp.clock(%L, 'ENTRY', %L, 48.9, 2.3, 10, false)$$, :E2, :S2), '%Photo obligatoire%', 'entry without photo refused');
select throws_ok(format($$select tests.exec_as(%L, 'select public.clock_event(''ENTRY'', ''00000000-0000-0000-0000-0000000000e1/x.jpg'', ''00000000-0000-0000-0000-0000000005a2'', 48.9, 2.3, 10)')$$, :E2),
  '42501', null, 'photo from another employee folder refused');
select throws_like(format($$select tests.exec_as(%L, 'select public.clock_event(''ENTRY'', auth.uid()::text || ''/missing.jpg'', ''00000000-0000-0000-0000-0000000005a2'', 48.9, 2.3, 10)')$$, :E2),
  '%introuvable%', 'photo that was never uploaded refused');
select throws_like(format($$select tests.exec_as(%L, 'select public.clock_event(''ENTRY'', tests.photo(auth.uid(), ''2 hours''), ''00000000-0000-0000-0000-0000000005a2'', 48.9, 2.3, 10)')$$, :E2),
  '%trop ancienne%', 'old photo refused');

-- Geofence: S2 enforces, S1 only flags
select throws_like(format($$select pg_temp.clock(%L, 'ENTRY', %L, 48.95, 2.3)$$, :E2, :S2), '%hors de la zone%', 'outside an enforced zone refused');
select throws_like(format($$select pg_temp.clock(%L, 'ENTRY', %L, null, null, null)$$, :E2, :S2), '%Position requise%', 'no position on an enforced site refused');
select lives_ok(format($$select pg_temp.clock(%L, 'ENTRY', %L, 48.9003, 2.3001, 15)$$, :E2, :S2), 'inside an enforced zone accepted');
select lives_ok(format($$select pg_temp.clock(%L, 'SITE_CHANGE', %L, 48.8666, 2.3522)$$, :E2, :S1), 'moving to a flag-mode site, outside its zone');
select is((select flags from public.attendance_events where user_id = :E2 and event_type = 'SITE_CHANGE'),
  array['site_not_assigned','outside_geofence'], 'unassigned site and outside zone are flagged, not hidden');
select is((select site_id from public.shifts where user_id = :E2), :S1::uuid, 'one shift follows the move between sites');

-- Remote work
select lives_ok(format($$select pg_temp.clock(%L, 'ENTRY', %L)$$, :R, :REM), 'remote entry without GPS');
select is((select geofence_status from public.attendance_events where user_id = :R), 'not_required', 'no location needed for remote work');

-- Offline punches and idempotent retries
select tests.exec_as(:R, 'select 1');
select lives_ok(format($$select tests.exec_as(%L, 'select public.clock_event(''EXIT'', tests.photo(auth.uid()), null, null, null, null, now() + interval ''1 minute'', true, ''00000000-0000-0000-0000-00000000aaaa'')')$$, :R),
  'offline exit (device clock slightly ahead) accepted');
select is(tests.value_as(:R, $$select public.clock_event('EXIT', tests.photo(auth.uid()), null, null, null, null, now(), true, '00000000-0000-0000-0000-00000000aaaa')->>'duplicate'$$),
  'true', 'retrying the same offline punch returns the stored one');
select is((select count(*) from public.attendance_events where user_id = :R and event_type = 'EXIT'), 1::bigint, 'no duplicate row after retry');
select throws_like(format($$select tests.exec_as(%L, 'select public.clock_event(''ENTRY'', tests.photo(auth.uid()), null, null, null, null, now() + interval ''1 hour'', true)')$$, :R),
  '%futur%', 'offline punch in the future refused');
select throws_like(format($$select tests.exec_as(%L, 'select public.clock_event(''ENTRY'', tests.photo(auth.uid()), null, null, null, null, now() - interval ''3 days'', true)')$$, :R),
  '%trop ancien%', 'offline punch older than the policy limit refused');

-- The legacy front end inserts directly: still validated
select throws_like(format($$select tests.exec_as(%L, 'insert into public.attendance_events(user_id, event_type, photo_path, workplace) values (auth.uid(), ''EXIT'', tests.photo(auth.uid()), ''Bureau'')')$$, tests.mk_user('legacy.direct@test.local')),
  '%Aucune entrée active%', 'legacy direct insert follows the same rules');

select * from finish();
rollback;
