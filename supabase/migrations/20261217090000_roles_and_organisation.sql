-- =============================================================================
-- 1/7  Roles, organisation, protected profiles
-- Additive: existing rows in public.profiles are kept. profiles.role is kept for
-- the current front end and is now derived from user_roles (never user-editable).
-- Fixes audit findings C2, H8, L6 (data side).
-- =============================================================================

create schema if not exists private;          -- helpers not exposed through the API
revoke all on schema private from public;
grant usage on schema private to authenticated, service_role;

-- "Is this statement coming straight from an app user?"  The role setting set by
-- PostgREST stays 'authenticated' even inside SECURITY DEFINER functions, so
-- current_user cannot be used for this. Trusted server functions call
-- private.trust() before writing protected rows; the flag ends with the transaction.
create or replace function private.is_client() returns boolean
language sql stable as $$
  select coalesce(current_setting('role', true), '') in ('authenticated','anon')
     and coalesce(current_setting('app.trusted', true), '') <> 'on'
$$;
-- trust() returns the previous value; untrust(prev) restores it, so nested
-- trusted calls (a decision that rebuilds shifts) keep the outer state.
create or replace function private.trust() returns text
language plpgsql volatile as $$
declare prev text := coalesce(current_setting('app.trusted', true), '');
begin perform set_config('app.trusted', 'on', true); return prev; end $$;
create or replace function private.untrust(p_prev text default '') returns void
language plpgsql volatile as $$
begin perform set_config('app.trusted', coalesce(p_prev, ''), true); end $$;

-- ---------------------------------------------------------------- organisation
create table if not exists public.departments (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.teams (
  id uuid primary key default gen_random_uuid(),
  department_id uuid references public.departments(id) on delete set null,
  name text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (department_id, name)
);

-- ---------------------------------------------------------------- profiles
alter table public.profiles add column if not exists employee_number text;
alter table public.profiles add column if not exists department_id uuid references public.departments(id) on delete set null;
alter table public.profiles add column if not exists team_id uuid references public.teams(id) on delete set null;
alter table public.profiles add column if not exists time_zone text not null default 'Europe/Paris';
alter table public.profiles add column if not exists active boolean not null default true;
alter table public.profiles add column if not exists updated_at timestamptz not null default now();
alter table public.profiles add column if not exists version integer not null default 1;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_employee_number_key') then
    alter table public.profiles add constraint profiles_employee_number_key unique (employee_number);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'profiles_time_zone_valid') then
    alter table public.profiles add constraint profiles_time_zone_valid
      check (now() at time zone time_zone is not null);
  end if;
end $$;
create index if not exists profiles_team_idx on public.profiles(team_id);
create index if not exists profiles_department_idx on public.profiles(department_id);

-- ---------------------------------------------------------------- roles
-- One row per role grant. Scope columns narrow the role:
--   site_manager -> site_id required, team_leader -> team_id required,
--   hr_manager may be limited to a department_id (null = whole company).
create table if not exists public.user_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null check (role in ('super_admin','admin','hr_manager','site_manager','team_leader','employee')),
  site_id uuid,                -- FK added in migration 2 once sites exist
  team_id uuid references public.teams(id) on delete cascade,
  department_id uuid references public.departments(id) on delete cascade,
  granted_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  constraint user_roles_scope_ok check (
    (role = 'site_manager' and site_id is not null and team_id is null)
    or (role = 'team_leader' and team_id is not null and site_id is null)
    or (role = 'hr_manager' and site_id is null and team_id is null)
    or (role in ('super_admin','admin','employee') and site_id is null and team_id is null and department_id is null)
  )
);
create unique index if not exists user_roles_unique
  on public.user_roles(user_id, role, coalesce(site_id, '00000000-0000-0000-0000-000000000000'::uuid),
                       coalesce(team_id, '00000000-0000-0000-0000-000000000000'::uuid),
                       coalesce(department_id, '00000000-0000-0000-0000-000000000000'::uuid));
create index if not exists user_roles_user_idx on public.user_roles(user_id);

-- Backfill from the legacy column: admin -> admin, everyone -> employee.
insert into public.user_roles(user_id, role)
select id, 'employee' from public.profiles
on conflict do nothing;
insert into public.user_roles(user_id, role)
select id, 'admin' from public.profiles where role = 'admin'
on conflict do nothing;
-- Existing admins already have full power; they also become super admins so that
-- someone can grant admin roles from the app after the migration.
insert into public.user_roles(user_id, role)
select id, 'super_admin' from public.profiles where role = 'admin'
on conflict do nothing;

-- ---------------------------------------------------------------- permission helpers
-- SECURITY DEFINER so RLS policies can call them without recursion.
create or replace function private.has_role(p_roles text[], p_user uuid default auth.uid())
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.user_roles r where r.user_id = p_user and r.role = any(p_roles))
$$;

create or replace function private.is_admin(p_user uuid default auth.uid())
returns boolean language sql stable security definer set search_path = '' as $$
  select private.has_role(array['super_admin','admin'], p_user)
$$;

-- HR with no department restriction, or admins.
create or replace function private.is_company_wide(p_user uuid default auth.uid())
returns boolean language sql stable security definer set search_path = '' as $$
  select private.is_admin(p_user) or exists (
    select 1 from public.user_roles r where r.user_id = p_user and r.role = 'hr_manager' and r.department_id is null)
$$;

-- Placeholder replaced in migration 2 (needs sites and assignments).
create or replace function private.manages_employee(p_target uuid, p_user uuid default auth.uid())
returns boolean language sql stable security definer set search_path = '' as $$
  select private.is_company_wide(p_user)
    or exists (select 1 from public.user_roles r join public.profiles p on p.id = p_target
               where r.user_id = p_user and r.role = 'hr_manager' and r.department_id = p.department_id)
    or exists (select 1 from public.user_roles r join public.profiles p on p.id = p_target
               where r.user_id = p_user and r.role = 'team_leader' and r.team_id = p.team_id)
$$;

create or replace function private.can_view_employee(p_target uuid, p_user uuid default auth.uid())
returns boolean language sql stable security definer set search_path = '' as $$
  select p_target = p_user or private.manages_employee(p_target, p_user)
$$;

-- Approvals (corrections, leave, absence classification): HR and admins in scope;
-- site managers and team leaders only when the policy allows it (migration 2).
create or replace function private.can_approve_for(p_target uuid, p_user uuid default auth.uid())
returns boolean language sql stable security definer set search_path = '' as $$
  select p_target <> p_user and (
    private.is_company_wide(p_user)
    or exists (select 1 from public.user_roles r join public.profiles p on p.id = p_target
               where r.user_id = p_user and r.role = 'hr_manager' and r.department_id = p.department_id))
$$;

-- ---------------------------------------------------------------- keep legacy profiles.role in sync
create or replace function private.sync_legacy_role() returns trigger
language plpgsql security definer set search_path = '' as $$
declare uid uuid := coalesce(new.user_id, old.user_id); prev text := current_setting('app.trusted', true);
begin
  perform private.trust();
  update public.profiles
     set role = case when private.is_admin(uid) then 'admin' else 'agent' end
   where id = uid;
  perform set_config('app.trusted', coalesce(prev, ''), true);
  return null;
end $$;
drop trigger if exists user_roles_sync_legacy on public.user_roles;
create trigger user_roles_sync_legacy after insert or update or delete on public.user_roles
  for each row execute function private.sync_legacy_role();

-- ---------------------------------------------------------------- profile protection (C2)
-- Whatever RLS says, a non-admin can only change their own full_name.
create or replace function private.protect_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_client() then
    -- server-side maintenance (role sync, SQL editor, service role)
    if new.role is distinct from old.role and current_setting('app.trusted', true) = 'on' then
      new.updated_at := now(); new.version := old.version + 1;
      return new;
    end if;
  end if;
  if private.is_client() and not private.is_admin() then
    if new.id is distinct from old.id
       or new.role is distinct from old.role
       or new.email is distinct from old.email
       or new.employee_number is distinct from old.employee_number
       or new.department_id is distinct from old.department_id
       or new.team_id is distinct from old.team_id
       or new.time_zone is distinct from old.time_zone
       or new.active is distinct from old.active then
      raise exception 'Modification non autorisée du profil.' using errcode = '42501';
    end if;
  end if;
  -- profiles.role is derived from user_roles; direct edits are ignored.
  if new.role is distinct from old.role then
    new.role := old.role;
  end if;
  new.updated_at := now();
  new.version := old.version + 1;
  return new;
end $$;
drop trigger if exists profiles_protect on public.profiles;
create trigger profiles_protect before update on public.profiles
  for each row execute function private.protect_profile();

-- New accounts always get the employee role (the legacy trigger creates the profile).
create or replace function private.grant_default_role() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.user_roles(user_id, role) values (new.id, 'employee') on conflict do nothing;
  return new;
end $$;
drop trigger if exists profiles_default_role on public.profiles;
create trigger profiles_default_role after insert on public.profiles
  for each row execute function private.grant_default_role();

-- Users may not grant roles to themselves, and only super admins grant admin roles.
create or replace function private.protect_user_roles() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r public.user_roles := coalesce(new, old);
begin
  if private.is_client() then
    if r.user_id = auth.uid() then
      raise exception 'Vous ne pouvez pas modifier vos propres rôles.' using errcode = '42501';
    end if;
    if r.role in ('super_admin','admin') and not private.has_role(array['super_admin']) then
      raise exception 'Seul un super administrateur peut attribuer ce rôle.' using errcode = '42501';
    end if;
    if not private.is_admin() then
      raise exception 'Action réservée aux administrateurs.' using errcode = '42501';
    end if;
  end if;
  return coalesce(new, old);
end $$;
drop trigger if exists user_roles_protect on public.user_roles;
create trigger user_roles_protect before insert or update or delete on public.user_roles
  for each row execute function private.protect_user_roles();
