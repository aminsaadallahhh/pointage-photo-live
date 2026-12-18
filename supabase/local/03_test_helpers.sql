-- LOCAL TESTING ONLY. Helpers used by supabase/tests/*.sql
create schema if not exists tests;
grant usage on schema tests to authenticated;

create or replace function tests.mk_user(p_email text, p_name text default null, p_tz text default 'Europe/Paris')
returns uuid language plpgsql as $$
declare u uuid := gen_random_uuid();
begin
  insert into auth.users(id, email, raw_user_meta_data) values (u, p_email, jsonb_build_object('full_name', coalesce(p_name, p_email)));
  update public.profiles set time_zone = p_tz where id = u;
  return u;
end $$;

-- act as a signed-in user for the rest of the transaction
create or replace function tests.login(p_user uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end $$;
create or replace function tests.logout() returns void language plpgsql as $$
begin
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
end $$;
grant execute on all functions in schema tests to authenticated;

-- a freshly uploaded photo in the caller's folder (as the storage API would do)
create or replace function tests.photo(p_user uuid, p_age interval default '0'::interval) returns text
language plpgsql security definer as $$
declare n text := p_user::text || '/' || gen_random_uuid()::text || '.jpg';
begin
  insert into storage.objects(bucket_id, name, owner, created_at) values ('attendance-photos', n, p_user, now() - p_age);
  return n;
end $$;
grant execute on function tests.photo(uuid, interval) to authenticated;

-- a past punch at an exact time (written like an approved correction), then shifts rebuilt
create or replace function tests.punch_at(p_user uuid, p_type text, p_local text, p_site uuid default null)
returns uuid language plpgsql as $$
declare tz text; id uuid;
begin
  select time_zone into tz from public.profiles where profiles.id = p_user;
  insert into public.attendance_events(user_id, event_type, occurred_at, site_id, source, note)
  values (p_user, p_type, (p_local::timestamp) at time zone tz, p_site, 'correction', 'test')
  returning attendance_events.id into id;
  perform private.rebuild_shifts(p_user);
  return id;
end $$;

-- Mon-Fri plan, from a date
create or replace function tests.plan(p_user uuid, p_from date, p_start text, p_end text, p_break int, p_days int[] default array[1,2,3,4,5])
returns void language plpgsql as $$
declare pat jsonb := '{}'; d int;
begin
  for d in 1..7 loop
    pat := pat || jsonb_build_object(d::text, case when d = any(p_days)
             then jsonb_build_array(jsonb_build_object('start', p_start, 'end', p_end, 'break_min', p_break)) else '[]'::jsonb end);
  end loop;
  insert into public.schedule_versions(user_id, effective_from, pattern) values (p_user, p_from, pat);
end $$;

create or replace function tests.day(p_user uuid, p_day date) returns jsonb language sql as $$
  select private.compute_day(p_user, p_day)
$$;

-- Fixed cast used by every test file (created inside each test transaction).
--   A  admin (legacy)     H  HR manager       SM site manager of S1
--   TL team leader of T1  E1 employee, team T1, assigned S1
--   E2 employee assigned S2   R remote employee
create or replace function tests.fixture() returns void language plpgsql as $$
begin
  insert into auth.users(id, email, raw_user_meta_data) values
    ('00000000-0000-0000-0000-0000000000b1','hr@test.local','{"full_name":"RH"}'),
    ('00000000-0000-0000-0000-0000000000c1','sm@test.local','{"full_name":"Chef de chantier"}'),
    ('00000000-0000-0000-0000-0000000000d1','tl@test.local','{"full_name":"Chef d''équipe"}'),
    ('00000000-0000-0000-0000-0000000000e1','e1@test.local','{"full_name":"Employé 1"}'),
    ('00000000-0000-0000-0000-0000000000e2','e2@test.local','{"full_name":"Employé 2"}'),
    ('00000000-0000-0000-0000-0000000000e3','r@test.local','{"full_name":"Télétravailleur"}');
  insert into public.teams(id, name) values ('00000000-0000-0000-0000-0000000007a1', 'Équipe A');
  update public.profiles set team_id = '00000000-0000-0000-0000-0000000007a1'
   where id in ('00000000-0000-0000-0000-0000000000e1','00000000-0000-0000-0000-0000000000d1');
  insert into public.sites(id, name, kind, latitude, longitude, radius_m, geofence_mode) values
    ('00000000-0000-0000-0000-0000000005a1','Chantier Paris','site',48.8566,2.3522,150,'flag'),
    ('00000000-0000-0000-0000-0000000005a2','Bureau Nord','office',48.9000,2.3000,100,'enforce'),
    ('00000000-0000-0000-0000-0000000005a3','Télétravail','remote',null,null,150,'off');
  insert into public.site_assignments(user_id, site_id, valid_from) values
    ('00000000-0000-0000-0000-0000000000e1','00000000-0000-0000-0000-0000000005a1','2026-01-01'),
    ('00000000-0000-0000-0000-0000000000e2','00000000-0000-0000-0000-0000000005a2','2026-01-01'),
    ('00000000-0000-0000-0000-0000000000e3','00000000-0000-0000-0000-0000000005a3','2026-01-01');
  insert into public.user_roles(user_id, role, site_id, team_id) values
    ('00000000-0000-0000-0000-0000000000b1','hr_manager',null,null),
    ('00000000-0000-0000-0000-0000000000c1','site_manager','00000000-0000-0000-0000-0000000005a1',null),
    ('00000000-0000-0000-0000-0000000000d1','team_leader',null,'00000000-0000-0000-0000-0000000007a1');
end $$;

-- Run SQL as a user, then come back to the test runner's role.
create or replace function tests.exec_as(p_user text, p_sql text) returns void language plpgsql as $$
begin
  if p_user is null then
    perform set_config('role', 'anon', true);
  else
    perform tests.login(p_user::uuid);
  end if;
  execute p_sql;
  perform tests.logout();
end $$;
create or replace function tests.value_as(p_user text, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  if p_user is null then perform set_config('role', 'anon', true); else perform tests.login(p_user::uuid); end if;
  execute p_sql into v;
  perform tests.logout();
  return v;
end $$;
create or replace function tests.count_as(p_user text, p_sql text) returns bigint language plpgsql as $$
begin
  return tests.value_as(p_user, format('select count(*) from (%s) q', p_sql))::bigint;
end $$;
