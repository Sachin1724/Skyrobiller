-- Migration 0004: document history, payment attribution, event limit. Runs after shared_numbering and terminal_monitoring tests.
\set ON_ERROR_STOP on
reset role;

-- Counter 2 (approved) corrects the total of an invoice that Counter 1 issued: the old values are kept
set role authenticated;
set test.uid = '00000000-0000-0000-0000-00000000000b';
update documents set total = 120 where number = 'SKY/2026-27/0008';
reset role;
do $$ begin
  assert (select count(*) from document_revisions where document_id = (select id from documents where number = 'SKY/2026-27/0008')) = 1, 'one revision kept';
  assert (select old_total from document_revisions order by id desc limit 1) = 100, 'old total kept';
  assert (select changed_by from document_revisions order by id desc limit 1) = '00000000-0000-0000-0000-00000000000b', 'who changed it kept';
end $$;

-- A computer cannot read revisions
set role authenticated;
do $$ begin assert (select count(*) from document_revisions) = 0, 'a computer reads no revisions'; end $$;

-- A payment under another computer's name is refused; under its own it is accepted
do $$ begin
  insert into payments (id, invoice_number, amount, paid_on, method, recorded_by, created_ms)
    values ('P-FORGED', 'SKY/2026-27/0008', 10, '2026-11-24', 'Cash', '00000000-0000-0000-0000-00000000000a', 1);
  raise exception 'should have failed';
exception when insufficient_privilege then null;
end $$;
insert into payments (id, invoice_number, amount, paid_on, method, created_ms) values ('P-OWN', 'SKY/2026-27/0008', 10, '2026-11-24', 'Cash', 2);
reset role;
do $$ begin assert (select recorded_by from payments where id = 'P-OWN') = '00000000-0000-0000-0000-00000000000b', 'recorded under its own login'; end $$;

-- 40 log attempts in an hour keep only 30
set role authenticated;
set test.uid = '00000000-0000-0000-0000-00000000000d';
do $$ begin for i in 1..40 loop perform log_device_event('sync_error', '{}'::jsonb); end loop; end $$;
reset role;
do $$ begin
  assert (select count(*) from device_events where device_user_id = '00000000-0000-0000-0000-00000000000d' and event in ('signed_in', 'sync_error')) = 30, 'events capped at 30 an hour';
end $$;
select 'REVIEW HARDENING OK';
