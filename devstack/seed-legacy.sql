-- LOCAL DEVELOPMENT ONLY. Logins for the legacy sample users (password "test1234").
update auth.users set encrypted_password = crypt('test1234', gen_salt('bf')),
       email = case id when '00000000-0000-0000-0000-00000000a001' then 'admin@demo.local' else 'ouvrier@demo.local' end;
update public.profiles set email = 'admin@demo.local', full_name = 'Amine Admin' where id = '00000000-0000-0000-0000-00000000a001';
update public.profiles set email = 'ouvrier@demo.local', full_name = 'Karim Ouvrier' where id = '00000000-0000-0000-0000-00000000e001';
-- the baseline's recursive admin policy would fail on real Postgres too; replace it for the test
drop policy if exists "profiles self read" on public.profiles;
create or replace function public.legacy_is_admin() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin') $$;
create policy "profiles self read" on public.profiles for select using (auth.uid() = id or public.legacy_is_admin());
drop policy if exists "events read" on public.attendance_events;
create policy "events read" on public.attendance_events for select using (auth.uid() = user_id or public.legacy_is_admin());
grant select, insert, update on public.profiles, public.attendance_events to authenticated;
