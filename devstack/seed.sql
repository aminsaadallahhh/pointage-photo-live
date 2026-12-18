-- LOCAL DEVELOPMENT ONLY. Fake people and places for the dev server. Never load into a real project.
-- Every password is "test1234".
insert into auth.users(id, email, raw_user_meta_data, encrypted_password) values
  ('00000000-0000-0000-0000-0000000000b1','rh@demo.local','{"full_name":"Claire RH"}', crypt('test1234', gen_salt('bf'))),
  ('00000000-0000-0000-0000-0000000000c1','chef.chantier@demo.local','{"full_name":"Marc Chef de chantier"}', crypt('test1234', gen_salt('bf'))),
  ('00000000-0000-0000-0000-0000000000d1','chef.equipe@demo.local','{"full_name":"Sophie Chef d''équipe"}', crypt('test1234', gen_salt('bf'))),
  ('00000000-0000-0000-0000-0000000000e1','ouvrier@demo.local','{"full_name":"Karim Ouvrier"}', crypt('test1234', gen_salt('bf'))),
  ('00000000-0000-0000-0000-0000000000e2','bureau@demo.local','{"full_name":"Julie Bureau"}', crypt('test1234', gen_salt('bf'))),
  ('00000000-0000-0000-0000-0000000000e3','teletravail@demo.local','{"full_name":"Paul Télétravail"}', crypt('test1234', gen_salt('bf')));
update auth.users set encrypted_password = crypt('test1234', gen_salt('bf')), email = 'admin@demo.local'
 where id = '00000000-0000-0000-0000-00000000a001';
update public.profiles set email = 'admin@demo.local', full_name = 'Amine Admin' where id = '00000000-0000-0000-0000-00000000a001';
update auth.users set encrypted_password = crypt('test1234', gen_salt('bf')) where id = '00000000-0000-0000-0000-00000000e001';

insert into public.departments(id, name) values ('00000000-0000-0000-0000-0000000006a1','Travaux'), ('00000000-0000-0000-0000-0000000006a2','Administration');
insert into public.teams(id, name, department_id) values ('00000000-0000-0000-0000-0000000007a1','Équipe gros œuvre','00000000-0000-0000-0000-0000000006a1');
update public.profiles set department_id = '00000000-0000-0000-0000-0000000006a1', team_id = '00000000-0000-0000-0000-0000000007a1'
 where id in ('00000000-0000-0000-0000-0000000000e1','00000000-0000-0000-0000-0000000000d1');
update public.profiles set employee_number = 'E001' where id = '00000000-0000-0000-0000-0000000000e1';
update public.profiles set employee_number = 'C001' where id = '00000000-0000-0000-0000-0000000000d1';
update public.profiles set department_id = '00000000-0000-0000-0000-0000000006a2', employee_number = 'E002' where id = '00000000-0000-0000-0000-0000000000e2';
update public.profiles set department_id = '00000000-0000-0000-0000-0000000006a2', employee_number = 'E003' where id = '00000000-0000-0000-0000-0000000000e3';

insert into public.sites(id, name, kind, address, latitude, longitude, radius_m, geofence_mode, hourly_check_min) values
  ('00000000-0000-0000-0000-0000000005a1','Chantier Lyon Part-Dieu','site','Rue de la Villette, Lyon',45.7606,4.8597,200,'flag',null),
  ('00000000-0000-0000-0000-0000000005a2','Siège Lyon','office','Place Bellecour, Lyon',45.7578,4.8320,120,'enforce',null),
  ('00000000-0000-0000-0000-0000000005a3','Télétravail','remote',null,null,null,150,'off',null);
insert into public.site_assignments(user_id, site_id, valid_from) values
  ('00000000-0000-0000-0000-0000000000e1','00000000-0000-0000-0000-0000000005a1','2026-01-01'),
  ('00000000-0000-0000-0000-0000000000e1','00000000-0000-0000-0000-0000000005a2','2026-01-01'),
  ('00000000-0000-0000-0000-0000000000d1','00000000-0000-0000-0000-0000000005a1','2026-01-01'),
  ('00000000-0000-0000-0000-0000000000e2','00000000-0000-0000-0000-0000000005a2','2026-01-01'),
  ('00000000-0000-0000-0000-0000000000e3','00000000-0000-0000-0000-0000000005a3','2026-01-01'),
  ('00000000-0000-0000-0000-0000000000e3','00000000-0000-0000-0000-0000000005a2','2026-01-01');
insert into public.user_roles(user_id, role, site_id, team_id) values
  ('00000000-0000-0000-0000-0000000000b1','hr_manager',null,null),
  ('00000000-0000-0000-0000-0000000000c1','site_manager','00000000-0000-0000-0000-0000000005a1',null),
  ('00000000-0000-0000-0000-0000000000d1','team_leader',null,'00000000-0000-0000-0000-0000000007a1');

insert into public.schedule_templates(name, pattern) values
  ('Bureau 9h-17h30', '{"1":[{"start":"09:00","end":"17:30","break_min":60}],"2":[{"start":"09:00","end":"17:30","break_min":60}],"3":[{"start":"09:00","end":"17:30","break_min":60}],"4":[{"start":"09:00","end":"17:30","break_min":60}],"5":[{"start":"09:00","end":"17:30","break_min":60}]}'),
  ('Chantier 7h30-16h30', '{"1":[{"start":"07:30","end":"16:30","break_min":60}],"2":[{"start":"07:30","end":"16:30","break_min":60}],"3":[{"start":"07:30","end":"16:30","break_min":60}],"4":[{"start":"07:30","end":"16:30","break_min":60}],"5":[{"start":"07:30","end":"16:30","break_min":60}]}');
insert into public.schedule_versions(user_id, effective_from, pattern, template_id)
select p.id, '2026-01-01', t.pattern, t.id from public.profiles p join public.schedule_templates t
  on t.name = case when p.department_id = '00000000-0000-0000-0000-0000000006a1' then 'Chantier 7h30-16h30' else 'Bureau 9h-17h30' end
 where p.id <> '00000000-0000-0000-0000-00000000a001';
insert into public.holidays(day, name) values ('2026-11-11','Armistice'), ('2026-12-25','Noël'), ('2027-01-01','Jour de l''an');

-- Two weeks of history for the site worker (written as past corrections)
do $$
declare d date; u uuid := '00000000-0000-0000-0000-0000000000e1';
begin
  for d in select g::date from generate_series(date '2026-12-01', date '2026-12-16', interval '1 day') g loop
    continue when extract(isodow from d) > 5 or d = date '2026-12-09';
    insert into public.attendance_events(user_id, event_type, occurred_at, site_id, source, note) values
      (u, 'ENTRY', (d + time '07:30' + (extract(day from d)::int % 3) * interval '6 minutes') at time zone 'Europe/Paris', '00000000-0000-0000-0000-0000000005a1', 'correction', 'Données de démonstration'),
      (u, 'BREAK_START', (d + time '12:00') at time zone 'Europe/Paris', '00000000-0000-0000-0000-0000000005a1', 'correction', 'Données de démonstration'),
      (u, 'BREAK_END', (d + time '13:00') at time zone 'Europe/Paris', '00000000-0000-0000-0000-0000000005a1', 'correction', 'Données de démonstration');
    if d <> date '2026-12-15' then
      insert into public.attendance_events(user_id, event_type, occurred_at, site_id, source, note) values
        (u, 'EXIT', (d + time '16:30' + (extract(day from d)::int % 2) * interval '45 minutes') at time zone 'Europe/Paris', '00000000-0000-0000-0000-0000000005a1', 'correction', 'Données de démonstration');
    end if;
  end loop;
  perform private.rebuild_shifts(u);
end $$;
