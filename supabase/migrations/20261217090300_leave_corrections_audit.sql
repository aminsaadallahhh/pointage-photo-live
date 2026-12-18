-- =============================================================================
-- 4/7  Audit log, leave, corrections, absence classification, period locks.
-- Fixes audit findings H10, C3 (absences), rules 5, 7, 9 and concurrent edits.
-- Every decision function takes the version the user saw (optimistic locking):
-- if someone else changed the row meanwhile, the second save is refused.
-- Stale versions raise SQLSTATE PT409 (PostgREST answers HTTP 409). Never use 40001 here:
-- PostgREST treats 40001 as a serialization failure and retries the call forever.
-- =============================================================================

-- ---------------------------------------------------------------- audit log (insert-only)
create table if not exists public.audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor uuid,                         -- auth.uid() at the time, null for system jobs
  db_role text not null default current_user,
  table_name text not null,
  row_id text,
  action text not null check (action in ('INSERT','UPDATE','DELETE')),
  old_data jsonb,
  new_data jsonb
);
create index if not exists audit_log_row_idx on public.audit_log(table_name, row_id);
create index if not exists audit_log_actor_idx on public.audit_log(actor, at desc);

create or replace function private.audit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r jsonb := to_jsonb(coalesce(new, old));
begin
  insert into public.audit_log(actor, table_name, row_id, action, old_data, new_data)
  values (auth.uid(), tg_table_name, coalesce(r->>'id', r->>'user_id'), tg_op,
          case when tg_op <> 'INSERT' then to_jsonb(old) end,
          case when tg_op <> 'DELETE' then to_jsonb(new) end);
  return null;
end $$;

create or replace function private.protect_audit() returns trigger
language plpgsql as $$
begin
  raise exception 'Le journal d''audit est en lecture seule.' using errcode = '42501';
end $$;
drop trigger if exists audit_log_readonly on public.audit_log;
create trigger audit_log_readonly before update or delete on public.audit_log
  for each row execute function private.protect_audit();

-- ---------------------------------------------------------------- leave
create table if not exists public.leave_types (
  code text primary key,
  name text not null,
  paid boolean not null,
  counts_as_worked boolean not null default false,   -- e.g. training paid as work time
  active boolean not null default true
);
-- Starting values only: edit them in the app to match the company's rules.
insert into public.leave_types(code, name, paid, counts_as_worked) values
  ('CP',   'Congés payés',            true,  false),
  ('RTT',  'RTT',                     true,  false),
  ('MAL',  'Arrêt maladie',           false, false),
  ('SS',   'Congé sans solde',        false, false),
  ('FORM', 'Formation',               true,  true),
  ('AUT',  'Absence autorisée',       false, false)
on conflict (code) do nothing;

create table if not exists public.leave_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  leave_type text not null references public.leave_types(code),
  start_date date not null,
  end_date date not null,
  half_day text check (half_day in ('am','pm')),     -- only for single-day requests
  reason text,
  status text not null default 'pending' check (status in ('pending','approved','rejected','cancelled')),
  requested_by uuid references public.profiles(id),
  decided_by uuid references public.profiles(id),
  decided_at timestamptz,
  decision_note text,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  check (end_date >= start_date),
  check (half_day is null or start_date = end_date)
);
create index if not exists leave_requests_user_idx on public.leave_requests(user_id, start_date);
create index if not exists leave_requests_status_idx on public.leave_requests(status) where status = 'pending';

-- ---------------------------------------------------------------- corrections
create table if not exists public.correction_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('add','void','retime')),
  target_event_id uuid references public.attendance_events(id),
  event_type text check (event_type in ('ENTRY','EXIT','BREAK_START','BREAK_END','TRAVEL_START','SITE_CHANGE')),
  proposed_time timestamptz,
  site_id uuid references public.sites(id),
  reason text not null check (length(trim(reason)) >= 3),
  status text not null default 'pending' check (status in ('pending','approved','rejected','cancelled')),
  requested_by uuid references public.profiles(id),
  decided_by uuid references public.profiles(id),
  decided_at timestamptz,
  decision_note text,
  applied_event_id uuid references public.attendance_events(id),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  check ((kind = 'add' and event_type is not null and proposed_time is not null and target_event_id is null)
      or (kind = 'void' and target_event_id is not null)
      or (kind = 'retime' and target_event_id is not null and proposed_time is not null))
);
create index if not exists correction_requests_user_idx on public.correction_requests(user_id, created_at desc);
create index if not exists correction_requests_pending_idx on public.correction_requests(status) where status = 'pending';

-- ---------------------------------------------------------------- absence classification
-- A day with no punch is "no record" until someone qualifies it (rule 5).
create table if not exists public.day_decisions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  day date not null,
  status text not null check (status in ('absent_unjustified','absent_justified','not_expected')),
  note text,
  decided_by uuid references public.profiles(id),
  decided_at timestamptz not null default now(),
  version integer not null default 1,
  unique (user_id, day)
);

-- ---------------------------------------------------------------- period locks
create table if not exists public.period_locks (
  id uuid primary key default gen_random_uuid(),
  period_start date not null,
  period_end date not null,
  locked_by uuid references public.profiles(id),
  locked_at timestamptz not null default now(),
  unlocked_by uuid references public.profiles(id),
  unlocked_at timestamptz,
  check (period_end >= period_start)
);
create table if not exists public.timesheet_snapshots (
  lock_id uuid not null references public.period_locks(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  day date not null,
  data jsonb not null,
  primary key (lock_id, user_id, day)
);

create or replace function private.is_locked(p_day date) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.period_locks
                  where unlocked_at is null and p_day between period_start and period_end)
$$;

-- ---------------------------------------------------------------- request guards
create or replace function private.before_request_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare ev public.attendance_events;
begin
  new.requested_by := coalesce(auth.uid(), new.requested_by);
  if private.is_client() then
    new.status := 'pending'; new.decided_by := null; new.decided_at := null;
    new.decision_note := null; new.version := 1;
    if tg_table_name = 'correction_requests' then new.applied_event_id := null; end if;
    if new.user_id <> auth.uid() and not private.manages_employee(new.user_id) then
      raise exception 'Vous ne pouvez faire cette demande que pour vous-même ou votre équipe.' using errcode = '42501';
    end if;
  end if;
  if tg_table_name = 'leave_requests' then
    if exists (select 1 from public.leave_requests l
                where l.user_id = new.user_id and l.status in ('pending','approved') and l.id <> new.id
                  and daterange(l.start_date, l.end_date, '[]') && daterange(new.start_date, new.end_date, '[]')
                  and (l.half_day is null or new.half_day is null or l.half_day = new.half_day)) then
      raise exception 'Une demande d''absence existe déjà sur cette période.';
    end if;
  else
    if new.target_event_id is not null then
      select * into ev from public.attendance_events where id = new.target_event_id;
      if ev.user_id is distinct from new.user_id then
        raise exception 'Le pointage visé n''appartient pas à cet employé.';
      end if;
      if ev.voided_at is not null then
        raise exception 'Ce pointage est déjà annulé.';
      end if;
    end if;
    if new.proposed_time is not null and new.proposed_time > now() then
      raise exception 'L''heure proposée ne peut pas être dans le futur.';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists leave_requests_guard on public.leave_requests;
create trigger leave_requests_guard before insert on public.leave_requests
  for each row execute function private.before_request_insert();
drop trigger if exists correction_requests_guard on public.correction_requests;
create trigger correction_requests_guard before insert on public.correction_requests
  for each row execute function private.before_request_insert();

-- Decisions only through the functions below.
create or replace function private.block_client_update() returns trigger
language plpgsql as $$
begin
  if private.is_client() then
    raise exception 'Utilisez l''action prévue (approuver, refuser, annuler).' using errcode = '42501';
  end if;
  return coalesce(new, old);
end $$;
drop trigger if exists leave_requests_no_client_update on public.leave_requests;
create trigger leave_requests_no_client_update before update or delete on public.leave_requests
  for each row execute function private.block_client_update();
drop trigger if exists correction_requests_no_client_update on public.correction_requests;
create trigger correction_requests_no_client_update before update or delete on public.correction_requests
  for each row execute function private.block_client_update();
drop trigger if exists day_decisions_no_client_write on public.day_decisions;
create trigger day_decisions_no_client_write before insert or update or delete on public.day_decisions
  for each row execute function private.block_client_update();
drop trigger if exists period_locks_no_client_write on public.period_locks;
create trigger period_locks_no_client_write before insert or update or delete on public.period_locks
  for each row execute function private.block_client_update();
drop trigger if exists timesheet_snapshots_no_client_write on public.timesheet_snapshots;
create trigger timesheet_snapshots_no_client_write before insert or update or delete on public.timesheet_snapshots
  for each row execute function private.block_client_update();

-- ---------------------------------------------------------------- decision functions
create or replace function public.decide_leave(p_id uuid, p_approve boolean, p_expected_version integer, p_note text default null)
returns public.leave_requests
language plpgsql security definer set search_path = '' as $$
declare
  prev_trust text; r public.leave_requests;
begin
  prev_trust := private.trust();
  select * into r from public.leave_requests where id = p_id for update;
  if not found then raise exception 'Demande introuvable.'; end if;
  if not private.can_approve_for(r.user_id) then
    raise exception 'Vous ne pouvez pas décider de cette demande.' using errcode = '42501';
  end if;
  if r.version <> p_expected_version then
    raise exception 'Cette demande a été modifiée par quelqu''un d''autre. Rechargez la page.' using errcode = 'PT409';
  end if;
  if r.status <> 'pending' then raise exception 'Cette demande a déjà été traitée.'; end if;
  if p_approve and exists (select 1 from generate_series(r.start_date, r.end_date, interval '1 day') d
                            where private.is_locked(d::date)) then
    raise exception 'Période clôturée : déverrouillez-la avant de valider.';
  end if;
  update public.leave_requests
     set status = case when p_approve then 'approved' else 'rejected' end,
         decided_by = auth.uid(), decided_at = now(), decision_note = p_note, version = version + 1
   where id = p_id returning * into r;
  perform private.untrust(prev_trust);
  return r;
end $$;

create or replace function public.cancel_leave(p_id uuid, p_expected_version integer)
returns public.leave_requests
language plpgsql security definer set search_path = '' as $$
declare
  prev_trust text; r public.leave_requests;
begin
  prev_trust := private.trust();
  select * into r from public.leave_requests where id = p_id for update;
  if not found or (r.user_id <> auth.uid() and not private.can_approve_for(r.user_id)) then
    raise exception 'Demande introuvable.' using errcode = '42501';
  end if;
  if r.version <> p_expected_version then
    raise exception 'Cette demande a été modifiée par quelqu''un d''autre. Rechargez la page.' using errcode = 'PT409';
  end if;
  if r.status = 'cancelled' or r.status = 'rejected' then raise exception 'Demande déjà close.'; end if;
  if r.status = 'approved' and r.user_id = auth.uid() then
    raise exception 'Une absence validée ne peut être annulée que par un responsable.';
  end if;
  if exists (select 1 from generate_series(r.start_date, r.end_date, interval '1 day') d where private.is_locked(d::date)) then
    raise exception 'Période clôturée.';
  end if;
  update public.leave_requests set status = 'cancelled', decided_by = auth.uid(), decided_at = now(), version = version + 1
   where id = p_id returning * into r;
  perform private.untrust(prev_trust);
  return r;
end $$;

create or replace function public.decide_correction(p_id uuid, p_approve boolean, p_expected_version integer, p_note text default null)
returns public.correction_requests
language plpgsql security definer set search_path = '' as $$
declare
  prev_trust text;
  r public.correction_requests;
  tgt public.attendance_events;
  new_ev uuid;
  from_ts timestamptz;
begin
  prev_trust := private.trust();
  select * into r from public.correction_requests where id = p_id for update;
  if not found then raise exception 'Demande introuvable.'; end if;
  if not private.can_approve_for(r.user_id) then
    raise exception 'Vous ne pouvez pas décider de cette demande.' using errcode = '42501';
  end if;
  if r.version <> p_expected_version then
    raise exception 'Cette demande a été modifiée par quelqu''un d''autre. Rechargez la page.' using errcode = 'PT409';
  end if;
  if r.status <> 'pending' then raise exception 'Cette demande a déjà été traitée.'; end if;

  if p_approve then
    if r.target_event_id is not null then
      select * into tgt from public.attendance_events where id = r.target_event_id for update;
      if tgt.voided_at is not null then raise exception 'Le pointage visé a déjà été annulé.'; end if;
    end if;
    if (tgt.id is not null and private.is_locked(private.local_date(tgt.occurred_at, r.user_id)))
       or (r.proposed_time is not null and private.is_locked(private.local_date(r.proposed_time, r.user_id))) then
      raise exception 'Période clôturée : déverrouillez-la avant de corriger.';
    end if;

    if r.kind in ('void','retime') then
      update public.attendance_events
         set voided_at = now(), voided_by = auth.uid(),
             void_reason = format('Correction %s : %s', r.id, r.reason)
       where id = tgt.id;
    end if;
    if r.kind in ('add','retime') then
      insert into public.attendance_events(user_id, event_type, occurred_at, site_id, source, corrects_event_id, note,
                                           workplace)
      values (r.user_id, coalesce(r.event_type, tgt.event_type), r.proposed_time, coalesce(r.site_id, tgt.site_id),
              'correction', tgt.id, r.reason,
              (select name from public.sites where id = coalesce(r.site_id, tgt.site_id)))
      returning id into new_ev;
    end if;
    from_ts := least(coalesce(r.proposed_time, 'infinity'), coalesce(tgt.occurred_at, 'infinity')) - interval '1 day';
    perform private.rebuild_shifts(r.user_id, from_ts);
  end if;

  update public.correction_requests
     set status = case when p_approve then 'approved' else 'rejected' end,
         decided_by = auth.uid(), decided_at = now(), decision_note = p_note,
         applied_event_id = new_ev, version = version + 1
   where id = p_id returning * into r;
  perform private.untrust(prev_trust);
  return r;
end $$;

create or replace function public.classify_day(p_user uuid, p_day date, p_status text, p_note text default null,
                                               p_expected_version integer default null)
returns public.day_decisions
language plpgsql security definer set search_path = '' as $$
declare
  prev_trust text; r public.day_decisions;
begin
  prev_trust := private.trust();
  if not private.can_approve_for(p_user) then
    raise exception 'Action non autorisée.' using errcode = '42501';
  end if;
  if private.is_locked(p_day) then raise exception 'Période clôturée.'; end if;
  select * into r from public.day_decisions where user_id = p_user and day = p_day for update;
  if found and r.version is distinct from p_expected_version then
    raise exception 'Cette journée a été modifiée par quelqu''un d''autre. Rechargez la page.' using errcode = 'PT409';
  end if;
  if p_status is null then
    delete from public.day_decisions where user_id = p_user and day = p_day;
    perform private.untrust(prev_trust);
    return null;
  end if;
  insert into public.day_decisions(user_id, day, status, note, decided_by)
  values (p_user, p_day, p_status, p_note, auth.uid())
  on conflict (user_id, day) do update
     set status = excluded.status, note = excluded.note, decided_by = excluded.decided_by,
         decided_at = now(), version = public.day_decisions.version + 1
  returning * into r;
  perform private.untrust(prev_trust);
  return r;
end $$;

-- ---------------------------------------------------------------- audit triggers
do $$
declare t text;
begin
  foreach t in array array['profiles','user_roles','departments','teams','sites','site_assignments','policies',
                           'policy_versions','schedule_templates','schedule_versions','schedule_exceptions','holidays',
                           'attendance_events','leave_types','leave_requests','correction_requests','day_decisions',
                           'period_locks'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_audit', t);
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function private.audit()',
                   t || '_audit', t);
  end loop;
end $$;
