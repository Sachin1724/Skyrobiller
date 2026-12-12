-- Terminal monitoring: which billing computers are connected, when each was last seen, and an audit trail.
-- The Skyrostore admin reads this with the service key (server side only); computers never read each other's events.

set search_path = billing;

alter table devices add column if not exists last_seen_at timestamptz;
alter table devices add column if not exists app_version text;
alter table devices add column if not exists approved_at timestamptz;

create table if not exists device_events (
  id bigint generated always as identity primary key,
  device_user_id uuid not null references devices(user_id) on delete cascade,
  event text not null check (event in ('registered', 'signed_in', 'approved', 'revoked', 'renamed', 'machine_mismatch', 'sync_error')),
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists device_events_by_device on device_events (device_user_id, created_at desc);
-- No policies on purpose: with RLS on and nothing granted, only the service key (admin) can read or write directly.
alter table device_events enable row level security;

-- Status and name changes are logged by the database itself, whoever makes them.
create or replace function devices_audit() returns trigger
language plpgsql security definer set search_path = billing as $$
begin
  if tg_op = 'INSERT' then
    insert into device_events (device_user_id, event, detail) values (new.user_id, 'registered', jsonb_build_object('name', new.name));
    return new;
  end if;
  if new.status is distinct from old.status and new.status in ('approved', 'revoked') then
    if new.status = 'approved' then new.approved_at := now(); end if;
    insert into device_events (device_user_id, event, detail)
      values (new.user_id, new.status, jsonb_build_object('from', old.status, 'to', new.status));
  end if;
  if new.name is distinct from old.name then
    insert into device_events (device_user_id, event, detail) values (new.user_id, 'renamed', jsonb_build_object('from', old.name, 'to', new.name));
  end if;
  return new;
end $$;

drop trigger if exists devices_audit_ins on devices;
create trigger devices_audit_ins after insert on devices for each row execute function devices_audit();
drop trigger if exists devices_audit_upd on devices;
create trigger devices_audit_upd before update on devices for each row execute function devices_audit();

-- Heartbeat. Open to any signed-in computer, including a pending one, so the admin sees it waiting.
-- A different machine id from the registered one is logged (at most once an hour); it never blocks by itself.
create or replace function touch_device(p_version text, p_machine_id text) returns void
language plpgsql security definer set search_path = billing as $$
declare
  v_registered text;
begin
  update devices set last_seen_at = now(), app_version = left(p_version, 32)
    where user_id = auth.uid()
    returning machine_id into v_registered;
  if v_registered is not null and v_registered is distinct from p_machine_id
     and not exists (select 1 from device_events where device_user_id = auth.uid() and event = 'machine_mismatch' and created_at > now() - interval '1 hour') then
    insert into device_events (device_user_id, event, detail) values (auth.uid(), 'machine_mismatch', jsonb_build_object('seen', left(p_machine_id, 16)));
  end if;
end $$;

-- A computer may log only its own sign-ins and sync errors; approvals are written by the trigger above.
create or replace function log_device_event(p_event text, p_detail jsonb default '{}'::jsonb) returns void
language plpgsql security definer set search_path = billing as $$
begin
  if p_event not in ('signed_in', 'sync_error') then raise exception 'event not allowed'; end if;
  if not exists (select 1 from devices where user_id = auth.uid()) then return; end if;
  insert into device_events (device_user_id, event, detail) values (auth.uid(), p_event, case when length(coalesce(p_detail::text, '')) <= 500 then coalesce(p_detail, '{}'::jsonb) else '{}'::jsonb end);
end $$;

revoke execute on function touch_device, log_device_event from public, anon;
grant execute on function touch_device, log_device_event to authenticated;
