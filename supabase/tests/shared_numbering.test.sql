-- Run with: bash supabase/tests/run.sh   (plain Postgres in Docker, auth stubbed)
\set ON_ERROR_STOP on
insert into auth.users values ('00000000-0000-0000-0000-00000000000a'), ('00000000-0000-0000-0000-00000000000b'), ('00000000-0000-0000-0000-00000000000c');
insert into devices (user_id, name, machine_id, status) values
  ('00000000-0000-0000-0000-00000000000a', 'Counter 1', 'm1', 'approved'),
  ('00000000-0000-0000-0000-00000000000b', 'Counter 2', 'm2', 'approved'),
  ('00000000-0000-0000-0000-00000000000c', 'Unknown PC', 'm3', 'pending');
set role authenticated;

-- Counter 1 had issued SKY/2026-27/0007 before the cloud; importing it moves the series on
set test.uid = '00000000-0000-0000-0000-00000000000a';
select number from import_document('invoice', 'SKY/2026-27/0007', '2026-11-01', 'D-OLD', null, 'Old', 100, 'issued', '{}');
select number from issue_document('invoice', 'SKY', '2026-11-24', 'D-A1', null, 'A', 100, '{}');
do $$ begin assert (select number from documents where draft_id = 'D-A1') = 'SKY/2026-27/0008', 'continues after import'; end $$;

-- A retry of the same draft returns the same number
do $$ begin assert (select number from issue_document('invoice', 'SKY', '2026-11-24', 'D-A1', null, 'A', 100, '{}')) = 'SKY/2026-27/0008', 'retry'; end $$;

-- Counter 2 continues the same series
set test.uid = '00000000-0000-0000-0000-00000000000b';
do $$ begin assert (select number from issue_document('invoice', 'SKY', '2026-11-24', 'D-A1', null, 'B', 50, '{}')) = 'SKY/2026-27/0009', 'shared series, same draft id on another PC'; end $$;
-- New financial year restarts
do $$ begin assert (select number from issue_document('invoice', 'SKY', '2027-04-01', 'D-B2', null, 'B', 50, '{}')) = 'SKY/2027-28/0001', 'new year'; end $$;
-- Importing a number another computer owns fails
do $$ begin
  perform import_document('invoice', 'SKY/2026-27/0008', '2026-11-24', 'D-X', null, 'X', 1, 'issued', '{}');
  raise exception 'should have failed';
exception when raise_exception then
  if sqlerrm = 'should have failed' then raise; end if;
end $$;
-- The number cannot be edited, the content can
do $$ begin
  update documents set number = 'SKY/2026-27/0999' where draft_id = 'D-B2';
  raise exception 'should have failed';
exception when raise_exception then
  if sqlerrm = 'should have failed' then raise; end if;
end $$;
update documents set customer_name = 'Fixed' where draft_id = 'D-B2';

-- An unapproved computer cannot issue
set test.uid = '00000000-0000-0000-0000-00000000000c';
do $$ begin
  perform issue_document('invoice', 'SKY', '2026-11-24', 'D-C1', null, 'C', 1, '{}');
  raise exception 'should have failed';
exception when raise_exception then
  if sqlerrm = 'should have failed' then raise; end if;
end $$;
do $$ begin assert (select count(*) from documents) = 0, 'unapproved sees nothing'; end $$;
-- No direct inserts
do $$ begin
  insert into documents (kind, number, series, financial_year, seq, issue_date, total, body, issued_by, draft_id)
  values ('invoice', 'SKY/2026-27/0500', 'SKY', '2026-27', 500, '2026-11-24', 1, '{}', '00000000-0000-0000-0000-00000000000c', 'D-Z');
  raise exception 'should have failed';
exception when insufficient_privilege then null;
end $$;
reset role;
select 'SEQUENTIAL OK';
