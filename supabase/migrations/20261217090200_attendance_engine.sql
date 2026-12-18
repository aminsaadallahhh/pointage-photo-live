-- =============================================================================
-- 3/7  Attendance engine: validated punches, shifts, geofence, photo checks.
-- Fixes audit findings C1, H1, H2 (detection), H7, H9, M3 (reuse), M9, M10.
--
-- Design
--  * attendance_events stays the raw, append-only record. Existing rows are kept
--    and tagged source = 'legacy'.
--  * Every INSERT, whether it comes from clock_event() or from the current
--    front end's direct insert, goes through the same BEFORE INSERT trigger.
--    The current app therefore keeps working, and can no longer write an
--    impossible sequence.
--  * shifts is derived from events (one row per ENTRY..EXIT). A partial unique
--    index guarantees one open shift per employee, even under concurrency.
--  * Rows are never updated or deleted by clients. Corrections create new rows
--    and void old ones through approve_correction() (migration 4).
-- =============================================================================

-- ---------------------------------------------------------------- events: new columns
alter table public.attendance_events add column if not exists occurred_at timestamptz;
alter table public.attendance_events add column if not exists site_id uuid references public.sites(id) on delete restrict;
alter table public.attendance_events add column if not exists source text;
alter table public.attendance_events add column if not exists device_time timestamptz;
alter table public.attendance_events add column if not exists client_event_id uuid;
alter table public.attendance_events add column if not exists geofence_status text;
alter table public.attendance_events add column if not exists distance_m double precision;
alter table public.attendance_events add column if not exists flags text[] not null default '{}';
alter table public.attendance_events add column if not exists shift_id uuid;
alter table public.attendance_events add column if not exists voided_at timestamptz;
alter table public.attendance_events add column if not exists voided_by uuid references public.profiles(id);
alter table public.attendance_events add column if not exists void_reason text;
alter table public.attendance_events add column if not exists corrects_event_id uuid references public.attendance_events(id);
alter table public.attendance_events add column if not exists note text;

update public.attendance_events set occurred_at = created_at where occurred_at is null;
update public.attendance_events set source = 'legacy' where source is null;
alter table public.attendance_events alter column occurred_at set default now();
alter table public.attendance_events alter column occurred_at set not null;
alter table public.attendance_events alter column source set default 'app';
alter table public.attendance_events alter column source set not null;
alter table public.attendance_events alter column created_at set default now();
-- Corrections and sites without photo requirement have no photo.
alter table public.attendance_events alter column photo_path drop not null;

-- Replace whatever check constraint limited event_type to ENTRY/HOURLY/EXIT.
do $$
declare c record;
begin
  for c in select conname from pg_constraint
           where conrelid = 'public.attendance_events'::regclass and contype = 'c'
             and pg_get_constraintdef(oid) ilike '%event_type%' loop
    execute format('alter table public.attendance_events drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.attendance_events add constraint attendance_events_type_check
  check (event_type in ('ENTRY','EXIT','HOURLY','BREAK_START','BREAK_END','TRAVEL_START','SITE_CHANGE'));
alter table public.attendance_events drop constraint if exists attendance_events_source_check;
alter table public.attendance_events add constraint attendance_events_source_check
  check (source in ('app','offline','legacy','correction','manual'));
alter table public.attendance_events drop constraint if exists attendance_events_geofence_check;
alter table public.attendance_events add constraint attendance_events_geofence_check
  check (geofence_status is null or geofence_status in ('inside','outside','no_position','low_accuracy','not_required','no_site'));
alter table public.attendance_events drop constraint if exists attendance_events_coords_check;
alter table public.attendance_events add constraint attendance_events_coords_check
  check ((latitude is null) = (longitude is null)
         and (latitude is null or latitude between -90 and 90)
         and (longitude is null or longitude between -180 and 180)
         and (location_accuracy is null or location_accuracy >= 0));

create index if not exists attendance_events_user_time_idx on public.attendance_events(user_id, occurred_at desc);
create index if not exists attendance_events_time_idx on public.attendance_events(occurred_at desc);
create index if not exists attendance_events_site_time_idx on public.attendance_events(site_id, occurred_at desc);
create index if not exists attendance_events_shift_idx on public.attendance_events(shift_id);
create unique index if not exists attendance_events_client_id_key
  on public.attendance_events(user_id, client_event_id) where client_event_id is not null;
-- A photo proves one punch only. Created only if history has no reuse already.
do $$ begin
  if not exists (select photo_path from public.attendance_events where photo_path is not null
                 group by photo_path having count(*) > 1) then
    execute 'create unique index if not exists attendance_events_photo_key on public.attendance_events(photo_path) where photo_path is not null';
  else
    raise notice 'Existing photo reuse found: unique photo index NOT created. Review before go-live.';
  end if;
end $$;

-- ---------------------------------------------------------------- shifts
create table if not exists public.shifts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  work_date date not null,                  -- local date of the start, in the employee's time zone
  started_at timestamptz not null,
  ended_at timestamptz,
  state text not null check (state in ('working','on_break','travelling','closed','abandoned')),
  site_id uuid references public.sites(id),
  start_event_id uuid,                      -- null = the shift has no ENTRY (missing clock-in)
  end_event_id uuid,
  last_event_at timestamptz not null,
  anomalies text[] not null default '{}',
  created_at timestamptz not null default now(),
  check (ended_at is null or ended_at >= started_at)
);
create unique index if not exists shifts_one_open_per_user
  on public.shifts(user_id) where state in ('working','on_break','travelling');
create index if not exists shifts_user_date_idx on public.shifts(user_id, work_date);
create index if not exists shifts_date_idx on public.shifts(work_date);

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'attendance_events_shift_fk') then
    alter table public.attendance_events add constraint attendance_events_shift_fk
      foreign key (shift_id) references public.shifts(id) on delete set null deferrable initially deferred;
  end if;
end $$;

-- ---------------------------------------------------------------- state machine (single source of truth)
create or replace function private.next_state(p_state text, p_event text) returns text
language sql immutable as $$
  select case
    when coalesce(p_state, 'closed') in ('closed','abandoned') then
      case p_event when 'ENTRY' then 'working' end
    when p_state = 'working' then
      case p_event when 'EXIT' then 'closed' when 'BREAK_START' then 'on_break' when 'TRAVEL_START' then 'travelling'
                   when 'SITE_CHANGE' then 'working' when 'HOURLY' then 'working' end
    when p_state = 'on_break' then
      case p_event when 'BREAK_END' then 'working' when 'EXIT' then 'closed' end
    when p_state = 'travelling' then
      case p_event when 'SITE_CHANGE' then 'working' when 'EXIT' then 'closed' when 'HOURLY' then 'travelling'
                   when 'BREAK_START' then 'on_break' end
  end
$$;

create or replace function private.transition_error(p_state text, p_event text) returns text
language sql immutable as $$
  select case
    when p_event = 'ENTRY' then 'Vous avez déjà pointé votre entrée. Pointez la sortie avant une nouvelle entrée.'
    when coalesce(p_state, 'closed') in ('closed','abandoned') then 'Aucune entrée active : pointez d''abord votre entrée.'
    when p_state = 'on_break' then 'Vous êtes en pause : terminez la pause d''abord.'
    when p_event = 'BREAK_END' then 'Aucune pause en cours.'
    when p_event = 'SITE_CHANGE' and p_state = 'working' then 'Changement de site invalide.'
    else format('Action %s impossible dans l''état %s.', p_event, p_state)
  end
$$;

create or replace function private.try_uuid(p text) returns uuid
language plpgsql immutable as $$
begin return p::uuid; exception when others then return null; end $$;

create or replace function private.local_date(p_ts timestamptz, p_user uuid) returns date
language sql stable security definer set search_path = '' as $$
  select (p_ts at time zone coalesce((select time_zone from public.profiles where id = p_user), 'Europe/Paris'))::date
$$;

-- ---------------------------------------------------------------- validation trigger
create or replace function private.before_event_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  is_client boolean := private.is_client();
  pol jsonb;
  sh public.shifts;
  nxt text;
  last_ts timestamptz;
  st public.sites;
  assigned boolean;
  has_assignments boolean;
  needs_photo boolean;
  obj_created timestamptz;
  storage_ready boolean := to_regclass('storage.objects') is not null;
  interval_min integer;
  last_check timestamptz;
  max_acc double precision;
begin
  -- Corrections and manual entries are written only by approve_correction()/admin functions.
  if new.source in ('correction','manual','legacy') then
    if is_client then
      raise exception 'Source de pointage non autorisée.' using errcode = '42501';
    end if;
    return new;
  end if;

  if is_client then
    if auth.uid() is null or new.user_id is distinct from auth.uid() then
      raise exception 'Vous ne pouvez pointer que pour vous-même.' using errcode = '42501';
    end if;
  end if;
  if not exists (select 1 from public.profiles where id = new.user_id and active) then
    raise exception 'Compte inactif.' using errcode = '42501';
  end if;

  -- Server-controlled fields: the client cannot choose them.
  new.created_at := now();
  new.flags := '{}';
  new.voided_at := null; new.voided_by := null; new.void_reason := null; new.corrects_event_id := null;
  new.geofence_status := null; new.distance_m := null; new.shift_id := null;

  -- One punch at a time per employee (double tap, two devices, retries).
  perform pg_advisory_xact_lock(hashtextextended('attendance:' || new.user_id::text, 0));

  pol := private.policy_settings(new.user_id, current_date);

  -- Time of the punch: server clock, except a validated offline punch.
  if new.source = 'offline' then
    if new.device_time is null then
      raise exception 'Heure de l''appareil manquante pour un pointage hors ligne.';
    end if;
    if new.device_time > now() + interval '2 minutes' then
      raise exception 'Heure de pointage dans le futur refusée.';
    end if;
    if new.device_time < now() - make_interval(mins => (pol->>'offline_max_age_min')::int) then
      raise exception 'Pointage hors ligne trop ancien : demandez une correction à votre responsable.';
    end if;
    new.occurred_at := new.device_time;
    new.flags := array_append(new.flags, 'offline');
  else
    new.source := 'app';
    new.occurred_at := now();
  end if;

  select max(occurred_at) into last_ts from public.attendance_events
   where user_id = new.user_id and voided_at is null;
  if last_ts is not null and new.occurred_at < last_ts then
    raise exception 'Ce pointage est antérieur au dernier pointage enregistré.';
  end if;

  -- Sequence.
  select * into sh from public.shifts
   where user_id = new.user_id and state in ('working','on_break','travelling')
   for update;
  nxt := private.next_state(sh.state, new.event_type);
  if nxt is null then
    raise exception '%', private.transition_error(sh.state, new.event_type) using errcode = 'P0001';
  end if;

  -- Site: inherited from the open shift unless the punch changes it.
  if new.site_id is null and sh.id is not null and new.event_type <> 'SITE_CHANGE' then
    new.site_id := sh.site_id;
  end if;
  if new.event_type = 'SITE_CHANGE' and (new.site_id is null or new.site_id = sh.site_id) then
    raise exception 'Choisissez le nouveau site.';
  end if;
  if new.site_id is not null then
    select * into st from public.sites where id = new.site_id;
    if not found or not st.active then
      raise exception 'Site inconnu ou inactif.';
    end if;
    if new.workplace is null then new.workplace := st.name; end if;
    select exists (select 1 from public.site_assignments a
                    where a.user_id = new.user_id and a.site_id = new.site_id
                      and a.valid_from <= private.local_date(new.occurred_at, new.user_id) and (a.valid_to is null or a.valid_to >= private.local_date(new.occurred_at, new.user_id)))
      into assigned;
    if not assigned then
      if pol->>'unassigned_site_mode' = 'enforce' then
        raise exception 'Vous n''êtes pas affecté(e) à ce site.' using errcode = '42501';
      end if;
      new.flags := array_append(new.flags, 'site_not_assigned');
    end if;
  else
    select exists (select 1 from public.site_assignments a where a.user_id = new.user_id
                    and a.valid_from <= current_date and (a.valid_to is null or a.valid_to >= current_date))
      into has_assignments;
    if has_assignments and new.event_type in ('ENTRY','SITE_CHANGE') then
      new.flags := array_append(new.flags, 'no_site');
    end if;
  end if;

  -- Photo: required for entry, exit and hourly checks unless the site says otherwise.
  needs_photo := new.event_type in ('ENTRY','EXIT','HOURLY') and coalesce(st.require_photo, true);
  if needs_photo and new.photo_path is null then
    raise exception 'Photo obligatoire pour ce pointage.';
  end if;
  if new.photo_path is not null then
    if split_part(new.photo_path, '/', 1) <> new.user_id::text then
      raise exception 'Photo invalide.' using errcode = '42501';
    end if;
    if storage_ready then
      execute 'select created_at from storage.objects where bucket_id = $1 and name = $2'
        into obj_created using 'attendance-photos', new.photo_path;
      if obj_created is null then
        raise exception 'Photo introuvable : réessayez le pointage.';
      end if;
      if obj_created < now() - interval '10 minutes' then
        raise exception 'Photo trop ancienne : prenez une nouvelle photo.';
      end if;
    end if;
    if exists (select 1 from public.attendance_events where photo_path = new.photo_path) then
      raise exception 'Cette photo a déjà été utilisée.';
    end if;
  end if;

  -- Location and geofence.
  max_acc := (pol->>'max_location_accuracy_m')::double precision;
  if new.site_id is null then
    new.geofence_status := 'no_site';
  elsif st.kind = 'remote' or st.geofence_mode = 'off' then
    new.geofence_status := 'not_required';
  elsif new.event_type in ('ENTRY','EXIT','SITE_CHANGE','HOURLY') then
    if new.latitude is null then
      if new.event_type <> 'HOURLY' then
        new.geofence_status := 'no_position';
        if st.geofence_mode = 'enforce' then
          raise exception 'Position requise pour pointer sur ce site. Autorisez la localisation.';
        end if;
        new.flags := array_append(new.flags, 'no_position');
      end if;
    else
      new.distance_m := round(private.distance_m(new.latitude, new.longitude, st.latitude, st.longitude)::numeric, 1);
      if new.distance_m - coalesce(new.location_accuracy, 0) > st.radius_m then
        new.geofence_status := 'outside';
        if st.geofence_mode = 'enforce' then
          raise exception 'Vous êtes hors de la zone du site (% m).', round(new.distance_m) using errcode = '42501';
        end if;
        new.flags := array_append(new.flags, 'outside_geofence');
      elsif new.location_accuracy is not null and new.location_accuracy > max_acc then
        new.geofence_status := 'low_accuracy';
        new.flags := array_append(new.flags, 'low_accuracy');
      else
        new.geofence_status := 'inside';
      end if;
    end if;
  end if;

  -- Hourly check interval (site setting; 60 min when no site is set, as today).
  if new.event_type = 'HOURLY' then
    interval_min := case when st.id is null then 60 else st.hourly_check_min end;
    if interval_min is not null then
      select max(occurred_at) into last_check from public.attendance_events
       where shift_id = sh.id and event_type in ('ENTRY','HOURLY') and voided_at is null;
      if last_check is not null and new.occurred_at < last_check + make_interval(mins => interval_min) then
        raise exception 'La photo horaire n''est pas encore due.';
      end if;
    end if;
  end if;

  new.shift_id := case when new.event_type = 'ENTRY' then gen_random_uuid() else sh.id end;
  return new;
end $$;

create or replace function private.after_event_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.source not in ('app','offline') then
    return null;            -- corrections rebuild shifts themselves
  end if;
  if new.event_type = 'ENTRY' then
    insert into public.shifts(id, user_id, work_date, started_at, state, site_id, start_event_id, last_event_at)
    values (new.shift_id, new.user_id, private.local_date(new.occurred_at, new.user_id), new.occurred_at,
            'working', new.site_id, new.id, new.occurred_at);
  else
    update public.shifts s
       set state = private.next_state(s.state, new.event_type),
           ended_at = case when new.event_type = 'EXIT' then new.occurred_at else s.ended_at end,
           end_event_id = case when new.event_type = 'EXIT' then new.id else s.end_event_id end,
           site_id = case when new.event_type = 'SITE_CHANGE' then new.site_id else s.site_id end,
           last_event_at = new.occurred_at
     where s.id = new.shift_id;
  end if;
  return null;
end $$;

drop trigger if exists attendance_events_validate on public.attendance_events;
create trigger attendance_events_validate before insert on public.attendance_events
  for each row execute function private.before_event_insert();
drop trigger if exists attendance_events_shift on public.attendance_events;
create trigger attendance_events_shift after insert on public.attendance_events
  for each row execute function private.after_event_insert();

-- Append-only: clients never update or delete; internal functions may only
-- attach a shift or void a row (with a reason).
create or replace function private.protect_event() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if current_setting('app.allow_event_delete', true) = 'on' and not private.is_client() then
      return old;
    end if;
    raise exception 'Les pointages ne peuvent pas être supprimés. Utilisez une demande de correction.' using errcode = '42501';
  end if;
  if private.is_client() then
    raise exception 'Les pointages ne peuvent pas être modifiés. Utilisez une demande de correction.' using errcode = '42501';
  end if;
  if (to_jsonb(new) - array['shift_id','voided_at','voided_by','void_reason'])
     is distinct from (to_jsonb(old) - array['shift_id','voided_at','voided_by','void_reason']) then
    raise exception 'Seuls le rattachement et l''annulation d''un pointage peuvent être modifiés.';
  end if;
  if old.voided_at is not null and new.voided_at is distinct from old.voided_at then
    raise exception 'Pointage déjà annulé.';
  end if;
  if new.voided_at is not null and old.voided_at is null and coalesce(new.void_reason, '') = '' then
    raise exception 'Motif d''annulation obligatoire.';
  end if;
  return new;
end $$;
drop trigger if exists attendance_events_protect on public.attendance_events;
create trigger attendance_events_protect before update or delete on public.attendance_events
  for each row execute function private.protect_event();

-- ---------------------------------------------------------------- shift rebuild (corrections, legacy backfill)
-- Replays the valid events of one employee from p_from onwards with the same
-- state machine. Anomalies are recorded, never "fixed" by guessing.
create or replace function private.rebuild_shifts(p_user uuid, p_from timestamptz default '-infinity')
returns void language plpgsql security definer set search_path = '' as $$
declare
  prev_trust text;
  v_from timestamptz := p_from;
  ev record;
  cur public.shifts;
  nxt text;
begin
  prev_trust := private.trust();
  perform pg_advisory_xact_lock(hashtextextended('attendance:' || p_user::text, 0));
  -- Start at the beginning of the shift that contains p_from.
  select least(v_from, min(started_at)) into v_from from public.shifts
   where user_id = p_user and started_at <= p_from and coalesce(ended_at, 'infinity') >= p_from;
  v_from := coalesce(v_from, p_from);

  update public.attendance_events set shift_id = null where user_id = p_user and occurred_at >= v_from and shift_id is not null;
  delete from public.shifts where user_id = p_user and started_at >= v_from;

  cur := null;
  for ev in select * from public.attendance_events
             where user_id = p_user and occurred_at >= v_from and voided_at is null
             order by occurred_at, created_at, id loop
    nxt := private.next_state(cur.state, ev.event_type);
    if nxt is null and ev.event_type = 'ENTRY' then
      -- new ENTRY while a shift is open: the previous one is missing its exit
      update public.shifts set state = 'abandoned', anomalies = array_append(anomalies, 'missing_exit') where id = cur.id;
      cur := null;
      nxt := 'working';
    elsif nxt is null and cur.id is null then
      -- event without an ENTRY: open an anomalous shift so the time is visible, not lost
      insert into public.shifts(user_id, work_date, started_at, state, site_id, start_event_id, last_event_at, anomalies)
      values (p_user, private.local_date(ev.occurred_at, p_user), ev.occurred_at, 'working', ev.site_id, null, ev.occurred_at,
              array['missing_entry'])
      returning * into cur;
      nxt := private.next_state('working', ev.event_type);
      if nxt is null then
        update public.shifts set anomalies = array_append(anomalies, 'invalid_sequence') where id = cur.id;
        nxt := cur.state;
      end if;
    elsif nxt is null then
      update public.shifts set anomalies = array_append(anomalies, 'invalid_sequence:' || ev.event_type) where id = cur.id;
      update public.attendance_events set shift_id = cur.id where id = ev.id;
      continue;
    end if;

    if ev.event_type = 'ENTRY' then
      insert into public.shifts(user_id, work_date, started_at, state, site_id, start_event_id, last_event_at)
      values (p_user, private.local_date(ev.occurred_at, p_user), ev.occurred_at, 'working', ev.site_id, ev.id, ev.occurred_at)
      returning * into cur;
    else
      update public.shifts s set state = nxt,
             ended_at = case when ev.event_type = 'EXIT' then ev.occurred_at else s.ended_at end,
             end_event_id = case when ev.event_type = 'EXIT' then ev.id else s.end_event_id end,
             site_id = case when ev.event_type = 'SITE_CHANGE' then ev.site_id else s.site_id end,
             last_event_at = ev.occurred_at
       where s.id = cur.id returning * into cur;
    end if;
    update public.attendance_events set shift_id = cur.id where id = ev.id;
    if cur.state = 'closed' then cur := null; end if;
  end loop;
  perform private.untrust(prev_trust);
end $$;

-- Backfill shifts for existing history (legacy rows only have ENTRY/HOURLY/EXIT).
do $$
declare u uuid;
begin
  for u in select distinct user_id from public.attendance_events loop
    perform private.rebuild_shifts(u);
  end loop;
end $$;

-- ---------------------------------------------------------------- RPC used by the new front end
create or replace function public.clock_event(
  p_event_type text,
  p_photo_path text default null,
  p_site_id uuid default null,
  p_latitude double precision default null,
  p_longitude double precision default null,
  p_accuracy double precision default null,
  p_device_time timestamptz default null,
  p_offline boolean default false,
  p_client_event_id uuid default null,
  p_note text default null
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  ev public.attendance_events;
  sh public.shifts;
begin
  if auth.uid() is null then
    raise exception 'Non connecté.' using errcode = '42501';
  end if;
  -- Idempotent retries (offline sync, flaky network): same client id -> same row.
  if p_client_event_id is not null then
    select * into ev from public.attendance_events where user_id = auth.uid() and client_event_id = p_client_event_id;
    if found then
      select * into sh from public.shifts where id = ev.shift_id;
      return jsonb_build_object('event', to_jsonb(ev), 'shift', to_jsonb(sh), 'duplicate', true);
    end if;
  end if;
  insert into public.attendance_events(user_id, event_type, photo_path, site_id, latitude, longitude,
                                       location_accuracy, device_time, source, client_event_id, note)
  values (auth.uid(), upper(p_event_type), p_photo_path, p_site_id, p_latitude, p_longitude,
          p_accuracy, coalesce(p_device_time, now()), case when p_offline then 'offline' else 'app' end,
          p_client_event_id, nullif(trim(p_note), ''))
  returning * into ev;
  select * into sh from public.shifts where id = ev.shift_id;
  return jsonb_build_object('event', to_jsonb(ev), 'shift', to_jsonb(sh), 'duplicate', false);
end $$;

-- Current state for the clock screen in one round trip.
create or replace function public.my_clock_state() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'shift', (select to_jsonb(s) from public.shifts s
               where s.user_id = auth.uid() and s.state in ('working','on_break','travelling')),
    'last_check', (select max(e.occurred_at) from public.attendance_events e
                    join public.shifts s on s.id = e.shift_id
                   where e.user_id = auth.uid() and s.state in ('working','on_break','travelling')
                     and e.event_type in ('ENTRY','HOURLY') and e.voided_at is null),
    'server_time', now())
$$;
