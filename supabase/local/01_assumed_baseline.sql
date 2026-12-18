-- LOCAL TESTING ONLY. Never run on a Supabase project.
-- Reconstruction of the CURRENT production schema from what index.html and
-- INSTALLATION.txt reveal. The real supabase/schema.sql was not available.
-- It is written to be permissive on purpose (worst case), so the new
-- migrations are tested against a database that does NOT already protect itself.
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  full_name text,
  role text not null default 'agent' check (role in ('agent','admin')),
  created_at timestamptz not null default now()
);
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles(id, email, full_name)
  values (new.id, new.email, coalesce(new.raw_user_meta_data->>'full_name', ''))
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create table if not exists public.attendance_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  event_type text not null check (event_type in ('ENTRY','HOURLY','EXIT')),
  photo_path text not null,
  workplace text,
  latitude double precision,
  longitude double precision,
  location_accuracy double precision,
  created_at timestamptz not null default now()
);

-- Server-side 60-minute hourly rule mentioned in INSTALLATION.txt.
create or replace function public.enforce_hourly_interval() returns trigger
language plpgsql as $$
declare last_ts timestamptz;
begin
  if new.event_type = 'HOURLY' then
    select max(created_at) into last_ts from public.attendance_events
     where user_id = new.user_id and event_type in ('ENTRY','HOURLY');
    if last_ts is not null and now() < last_ts + interval '60 minutes' then
      raise exception 'Photo horaire refusée : intervalle de 60 minutes non atteint.';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists attendance_hourly_interval on public.attendance_events;
create trigger attendance_hourly_interval before insert on public.attendance_events
  for each row execute function public.enforce_hourly_interval();

alter table public.profiles enable row level security;
alter table public.attendance_events enable row level security;

-- Worst-case policies: a user may update their own profile row (role included).
create policy "profiles self read" on public.profiles for select using (auth.uid() = id or exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin'));
create policy "profiles self update" on public.profiles for update using (auth.uid() = id);
create policy "events self insert" on public.attendance_events for insert with check (auth.uid() = user_id);
create policy "events read" on public.attendance_events for select using (auth.uid() = user_id or exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin'));

insert into storage.buckets(id, name, public) values ('attendance-photos','attendance-photos', false) on conflict do nothing;
create policy "photos own folder insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'attendance-photos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "photos read" on storage.objects for select to authenticated
  using (bucket_id = 'attendance-photos');
