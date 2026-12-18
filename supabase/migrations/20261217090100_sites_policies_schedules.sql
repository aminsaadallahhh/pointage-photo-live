-- =============================================================================
-- 2/7  Sites and geofences, assignments, configurable policies, versioned
--      schedules, holidays.
-- Fixes audit findings H7 (data side), H9 (data side), C3 (inputs).
-- No business value is hardcoded in calculations: everything below is a setting.
-- =============================================================================

-- ---------------------------------------------------------------- sites
create table if not exists public.sites (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  kind text not null default 'office' check (kind in ('office','site','remote','other')),
  address text,
  latitude double precision check (latitude between -90 and 90),
  longitude double precision check (longitude between -180 and 180),
  radius_m integer not null default 150 check (radius_m between 10 and 50000),
  time_zone text not null default 'Europe/Paris' check (now() at time zone time_zone is not null),
  -- off: never checked, flag: accepted and flagged for review, enforce: refused outside the zone
  geofence_mode text not null default 'flag' check (geofence_mode in ('off','flag','enforce')),
  require_photo boolean not null default true,
  -- interval of the mandatory photo check while working; null = no hourly check on this site
  hourly_check_min integer default 60 check (hourly_check_min is null or hourly_check_min between 15 and 600),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version integer not null default 1,
  constraint sites_geofence_needs_point check (
    geofence_mode = 'off' or kind = 'remote' or (latitude is not null and longitude is not null))
);
create unique index if not exists sites_name_key on public.sites(lower(name));

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'user_roles_site_fk') then
    alter table public.user_roles add constraint user_roles_site_fk
      foreign key (site_id) references public.sites(id) on delete cascade;
  end if;
end $$;

-- Who is authorised to work where, and when. Remote work = assignment to a 'remote' site.
create table if not exists public.site_assignments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  site_id uuid not null references public.sites(id) on delete cascade,
  valid_from date not null default current_date,
  valid_to date,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  check (valid_to is null or valid_to >= valid_from),
  unique (user_id, site_id, valid_from)
);
create index if not exists site_assignments_site_idx on public.site_assignments(site_id);
create index if not exists site_assignments_user_idx on public.site_assignments(user_id);

-- ---------------------------------------------------------------- policies
create table if not exists public.policies (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  is_default boolean not null default false,
  created_at timestamptz not null default now()
);
create unique index if not exists policies_single_default on public.policies(is_default) where is_default;

-- A version applies from effective_from until the next version. Past versions are frozen.
create table if not exists public.policy_versions (
  id uuid primary key default gen_random_uuid(),
  policy_id uuid not null references public.policies(id) on delete cascade,
  effective_from date not null,
  settings jsonb not null default '{}'::jsonb check (jsonb_typeof(settings) = 'object'),
  note text,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  unique (policy_id, effective_from)
);

alter table public.profiles add column if not exists policy_id uuid references public.policies(id) on delete set null;

-- Every key the engine reads, with its default. Values marked "to confirm" in
-- docs/BUSINESS_RULES.md must be validated by HR before go-live.
create or replace function private.policy_defaults() returns jsonb
language sql immutable as $$
  select jsonb_build_object(
    'late_tolerance_min',            5,
    'early_leave_tolerance_min',     5,
    'daily_overtime_after_min',      null,     -- null = no daily threshold
    'weekly_overtime_after_min',     2100,     -- 35 h
    'break_paid',                    false,
    'min_break_after_work_min',      360,      -- flag if no break after 6 h
    'min_break_min',                 20,
    'travel_counts_as_work',         true,
    'night_start',                   '21:00',
    'night_end',                     '06:00',
    'missing_exit_after_min',        840,      -- flag an open shift after 14 h, never auto-close
    'max_location_accuracy_m',       100,
    'offline_max_age_min',           1440,
    'hourly_check_grace_min',        10,
    'unassigned_site_mode',          'flag',   -- flag | enforce
    'managers_can_approve',          false,    -- site managers / team leaders may approve corrections
    'count_leave_toward_overtime',   false
  )
$$;

-- Read-only access for the settings screen.
create or replace function public.policy_defaults() returns jsonb
language sql stable as $$ select private.policy_defaults() $$;

insert into public.policies(name, is_default)
select 'Politique par défaut', true
where not exists (select 1 from public.policies where is_default);
insert into public.policy_versions(policy_id, effective_from, settings, note)
select id, date '2000-01-01', '{}'::jsonb, 'Valeurs par défaut, à confirmer par les RH'
from public.policies p where is_default
  and not exists (select 1 from public.policy_versions v where v.policy_id = p.id);

create or replace function private.policy_settings(p_user uuid, p_day date)
returns jsonb language sql stable security definer set search_path = '' as $$
  select private.policy_defaults() || coalesce((
    select v.settings from public.policy_versions v
     where v.policy_id = coalesce((select policy_id from public.profiles where id = p_user),
                                  (select id from public.policies where is_default))
       and v.effective_from <= p_day
     order by v.effective_from desc limit 1), '{}'::jsonb)
$$;

-- ---------------------------------------------------------------- schedules
-- pattern: {"1":[{"start":"08:00","end":"17:00","break_min":60,"site_id":null}], ..., "7":[]}
-- keys are ISO weekdays (1 = Monday). end <= start means the shift ends the next day.
create or replace function private.valid_pattern(p jsonb) returns boolean
language plpgsql immutable as $$
declare k text; s jsonb;
begin
  if jsonb_typeof(p) <> 'object' then return false; end if;
  for k in select jsonb_object_keys(p) loop
    if k !~ '^[1-7]$' or jsonb_typeof(p->k) <> 'array' then return false; end if;
    for s in select jsonb_array_elements(p->k) loop
      if (s->>'start') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or (s->>'end') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
        return false;
      end if;
      if coalesce((s->>'break_min')::int, 0) < 0 then return false; end if;
    end loop;
  end loop;
  return true;
end $$;

create table if not exists public.schedule_templates (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  pattern jsonb not null check (private.valid_pattern(pattern)),
  created_at timestamptz not null default now()
);

create table if not exists public.schedule_versions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  effective_from date not null,
  pattern jsonb not null check (private.valid_pattern(pattern)),
  template_id uuid references public.schedule_templates(id) on delete set null,
  note text,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  unique (user_id, effective_from)
);

-- One-day replacement of the plan (shift swap, exceptional hours). [] = day off.
create table if not exists public.schedule_exceptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  day date not null,
  shifts jsonb not null check (private.valid_pattern(jsonb_build_object('1', shifts))),
  reason text,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  unique (user_id, day)
);

-- Rule 7: history is never rewritten by a schedule change.
create or replace function private.freeze_past_plans() returns trigger
language plpgsql security definer set search_path = '' as $$
declare d date;
begin
  if tg_table_name in ('schedule_versions','policy_versions') then
    d := case when tg_op = 'INSERT' then new.effective_from else old.effective_from end;
  else
    d := case when tg_op = 'INSERT' then new.day else old.day end;
  end if;
  if tg_op = 'UPDATE' and tg_table_name in ('schedule_versions','policy_versions')
     and new.effective_from <> old.effective_from then
    d := least(new.effective_from, old.effective_from);
  end if;
  if private.is_client() and d < current_date then
    raise exception 'Les plannings et règles passés ne peuvent pas être modifiés. Créez une nouvelle version à partir d''aujourd''hui.'
      using errcode = '42501';
  end if;
  return coalesce(new, old);
end $$;
drop trigger if exists schedule_versions_freeze on public.schedule_versions;
create trigger schedule_versions_freeze before insert or update or delete on public.schedule_versions
  for each row execute function private.freeze_past_plans();
drop trigger if exists schedule_exceptions_freeze on public.schedule_exceptions;
create trigger schedule_exceptions_freeze before insert or update or delete on public.schedule_exceptions
  for each row execute function private.freeze_past_plans();
drop trigger if exists policy_versions_freeze on public.policy_versions;
create trigger policy_versions_freeze before insert or update or delete on public.policy_versions
  for each row execute function private.freeze_past_plans();

-- ---------------------------------------------------------------- holidays
create table if not exists public.holidays (
  id uuid primary key default gen_random_uuid(),
  day date not null,
  name text not null,
  country text not null default 'FR',
  site_id uuid references public.sites(id) on delete cascade,
  created_at timestamptz not null default now()
);
create unique index if not exists holidays_unique
  on public.holidays(day, country, coalesce(site_id, '00000000-0000-0000-0000-000000000000'::uuid));

-- ---------------------------------------------------------------- scope helpers (replace migration 1 versions)
create or replace function private.manages_employee(p_target uuid, p_user uuid default auth.uid())
returns boolean language sql stable security definer set search_path = '' as $$
  select private.is_company_wide(p_user)
    or exists (select 1 from public.user_roles r join public.profiles p on p.id = p_target
               where r.user_id = p_user and r.role = 'hr_manager' and r.department_id = p.department_id)
    or exists (select 1 from public.user_roles r join public.profiles p on p.id = p_target
               where r.user_id = p_user and r.role = 'team_leader' and r.team_id = p.team_id)
    or exists (select 1 from public.user_roles r join public.site_assignments a on a.site_id = r.site_id
               where r.user_id = p_user and r.role = 'site_manager' and a.user_id = p_target
                 and a.valid_from <= current_date and (a.valid_to is null or a.valid_to >= current_date - 31))
$$;

create or replace function private.can_approve_for(p_target uuid, p_user uuid default auth.uid())
returns boolean language sql stable security definer set search_path = '' as $$
  select p_target <> p_user and (
    private.is_company_wide(p_user)
    or exists (select 1 from public.user_roles r join public.profiles p on p.id = p_target
               where r.user_id = p_user and r.role = 'hr_manager' and r.department_id = p.department_id)
    or ((private.policy_settings(p_target, current_date)->>'managers_can_approve')::boolean
        and private.manages_employee(p_target, p_user)))
$$;

create or replace function private.manages_site(p_site uuid, p_user uuid default auth.uid())
returns boolean language sql stable security definer set search_path = '' as $$
  select private.is_company_wide(p_user) or exists (
    select 1 from public.user_roles r where r.user_id = p_user and r.role = 'site_manager' and r.site_id = p_site)
$$;

-- Great-circle distance in metres (no PostGIS needed).
create or replace function private.distance_m(lat1 double precision, lng1 double precision,
                                              lat2 double precision, lng2 double precision)
returns double precision language sql immutable as $$
  select 2 * 6371008.8 * asin(sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2) +
    cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)))
$$;
