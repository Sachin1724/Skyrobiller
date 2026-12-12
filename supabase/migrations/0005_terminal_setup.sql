-- Terminal setup from the admin: the owner creates the login, the computer claims it once with a setup code.
-- A null machine_id means "created by the admin, not bound to a computer yet".

set search_path = billing;

alter table devices alter column machine_id drop not null;
-- Only the admin may create an unbound row: a computer registering itself must name its machine, or it could
-- insert an unbound row and approve itself through claim_device.
drop policy if exists devices_register on devices;
create policy devices_register on devices for insert to authenticated
  with check (user_id = auth.uid() and status = 'pending' and machine_id is not null);

alter table device_events drop constraint if exists device_events_event_check;
alter table device_events add constraint device_events_event_check
  check (event in ('registered', 'signed_in', 'approved', 'revoked', 'renamed', 'machine_mismatch', 'sync_error', 'claimed', 'reset'));

-- Binds this login to the computer that calls first and approves it (the owner created the login, so it is pre-approved).
-- Returns the device status, 'mismatch' when another computer already holds this login, or null when there is no row
-- (the old self-registration flow). A revoked login stays revoked.
create or replace function claim_device(p_machine_id text, p_host text) returns text
language plpgsql security definer set search_path = billing as $$
declare
  d devices%rowtype;
begin
  -- An access token outlives a reset by up to an hour; a token whose session was deleted (a reset computer) may not claim again
  if not exists (select 1 from auth.sessions where id = nullif(auth.jwt() ->> 'session_id', '')::uuid) then
    raise exception 'session ended, sign in again';
  end if;
  select * into d from devices where user_id = auth.uid() for update;
  if not found then return null; end if;
  if d.machine_id is null then
    update devices set machine_id = p_machine_id, status = case when status = 'pending' then 'approved' else status end
      where user_id = d.user_id returning status into d.status;
    insert into device_events (device_user_id, event, detail) values (d.user_id, 'claimed', jsonb_build_object('host', left(p_host, 64)));
    return d.status;
  end if;
  if d.machine_id = p_machine_id then return d.status; end if;
  insert into device_events (device_user_id, event, detail) values (d.user_id, 'machine_mismatch', jsonb_build_object('seen', left(p_machine_id, 16)));
  return 'mismatch';
end $$;

revoke execute on function claim_device from public, anon;
grant execute on function claim_device to authenticated;

-- Admin only (service key): frees the login for another computer. Pending status turns is_approved_device() false at once,
-- and deleting the sessions stops the old computer's refresh token.
create or replace function admin_reset_device(p_user uuid) returns void
language plpgsql security definer set search_path = billing as $$
begin
  update devices set machine_id = null, status = 'pending' where user_id = p_user;
  delete from auth.sessions where user_id = p_user;
  insert into device_events (device_user_id, event) select p_user, 'reset' where exists (select 1 from devices where user_id = p_user);
end $$;

revoke execute on function admin_reset_device from public, anon, authenticated;
grant execute on function admin_reset_device to service_role;
