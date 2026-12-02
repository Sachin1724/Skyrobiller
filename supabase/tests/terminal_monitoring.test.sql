-- Terminal monitoring (0003): audit trigger, heartbeat, mismatch log, and that a computer cannot approve itself or read the log.
-- Run with: bash supabase/tests/run.sh
\set ON_ERROR_STOP on
reset role;
insert into auth.users values ('00000000-0000-0000-0000-00000000000d');
insert into devices (user_id, name, machine_id) values ('00000000-0000-0000-0000-00000000000d', 'Counter 4', 'm4');
do $$ begin assert (select count(*) from device_events where device_user_id = '00000000-0000-0000-0000-00000000000d' and event = 'registered') = 1, 'registered is logged'; end $$;

-- The admin approves and renames (service key = no role, no RLS)
update devices set status = 'approved' where user_id = '00000000-0000-0000-0000-00000000000d';
update devices set name = 'Front desk' where user_id = '00000000-0000-0000-0000-00000000000d';
do $$ begin
  assert (select count(*) from device_events where device_user_id = '00000000-0000-0000-0000-00000000000d' and event = 'approved') = 1, 'approve logged once';
  assert (select count(*) from device_events where device_user_id = '00000000-0000-0000-0000-00000000000d' and event = 'renamed') = 1, 'rename logged once';
  assert (select approved_at from devices where user_id = '00000000-0000-0000-0000-00000000000d') is not null, 'approved_at stamped';
end $$;

-- Heartbeat from the computer itself
set role authenticated;
set test.uid = '00000000-0000-0000-0000-00000000000d';
select touch_device('1.5.0', 'm4');
reset role;
do $$ begin
  assert (select last_seen_at from devices where user_id = '00000000-0000-0000-0000-00000000000d') is not null, 'last_seen_at set';
  assert (select app_version from devices where user_id = '00000000-0000-0000-0000-00000000000d') = '1.5.0', 'version stored';
  assert (select count(*) from device_events where device_user_id = '00000000-0000-0000-0000-00000000000d' and event = 'machine_mismatch') = 0, 'same machine, no mismatch';
end $$;

-- A different machine id is logged, at most once an hour
set role authenticated;
select touch_device('1.5.0', 'OTHER-PC');
select touch_device('1.5.0', 'ANOTHER-PC');
reset role;
do $$ begin assert (select count(*) from device_events where device_user_id = '00000000-0000-0000-0000-00000000000d' and event = 'machine_mismatch') = 1, 'mismatch logged once an hour'; end $$;

-- The computer cannot read the log, and cannot flip its own status
update devices set status = 'revoked' where user_id = '00000000-0000-0000-0000-00000000000d';
set role authenticated;
set test.uid = '00000000-0000-0000-0000-00000000000d';
do $$ begin assert (select count(*) from device_events) = 0, 'a computer reads no events'; end $$;
update devices set status = 'approved' where user_id = '00000000-0000-0000-0000-00000000000d';
reset role;
do $$ begin assert (select status from devices where user_id = '00000000-0000-0000-0000-00000000000d') = 'revoked', 'cannot approve itself'; end $$;

-- A computer may log only its own sign-ins and sync errors
set role authenticated;
select log_device_event('signed_in', '{"host":"x"}');
do $$ begin
  perform log_device_event('approved');
  raise exception 'should have failed';
exception when raise_exception then
  if sqlerrm = 'should have failed' then raise; end if;
end $$;
reset role;
do $$ begin assert (select count(*) from device_events where device_user_id = '00000000-0000-0000-0000-00000000000d' and event = 'signed_in') = 1, 'sign-in logged'; end $$;
select 'TERMINAL MONITORING OK';
