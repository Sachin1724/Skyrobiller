-- Fixes from the PR review: a history of every change to an issued document, payments attributed to the
-- computer that recorded them, and a limit on the log a computer can write for itself.

-- 1. Every content change to an issued document keeps the previous values. Only the service key can read this.
set search_path = billing;

create table if not exists document_revisions (
  id bigint generated always as identity primary key,
  document_id uuid not null references documents(id),
  changed_by uuid,
  changed_at timestamptz not null default now(),
  old_status text not null,
  old_total numeric(14, 2) not null,
  old_customer_name text not null,
  old_body jsonb not null
);
create index if not exists document_revisions_by_document on document_revisions (document_id, changed_at desc);
alter table document_revisions enable row level security;

create or replace function documents_revision() returns trigger
language plpgsql security definer set search_path = billing as $$
begin
  insert into document_revisions (document_id, changed_by, old_status, old_total, old_customer_name, old_body)
    values (old.id, auth.uid(), old.status, old.total, old.customer_name, old.body);
  return new;
end $$;
drop trigger if exists documents_revision on documents;
create trigger documents_revision after update on documents for each row
  when (old.body is distinct from new.body or old.total is distinct from new.total
        or old.status is distinct from new.status or old.customer_name is distinct from new.customer_name)
  execute function documents_revision();

-- 2. A payment is recorded under the computer that sends it, never another's
drop policy if exists payments_insert on payments;
create policy payments_insert on payments for insert to authenticated with check (is_approved_device() and recorded_by = auth.uid());

-- 3. A computer can write at most 30 of its own sign-in and sync-error lines an hour
create or replace function log_device_event(p_event text, p_detail jsonb default '{}'::jsonb) returns void
language plpgsql security definer set search_path = billing as $$
begin
  if p_event not in ('signed_in', 'sync_error') then raise exception 'event not allowed'; end if;
  if not exists (select 1 from devices where user_id = auth.uid()) then return; end if;
  if (select count(*) from device_events
        where device_user_id = auth.uid() and event in ('signed_in', 'sync_error') and created_at > now() - interval '1 hour') >= 30 then
    return;
  end if;
  insert into device_events (device_user_id, event, detail)
    values (auth.uid(), p_event, case when length(coalesce(p_detail::text, '')) <= 500 then coalesce(p_detail, '{}'::jsonb) else '{}'::jsonb end);
end $$;
revoke execute on function log_device_event from public, anon;
grant execute on function log_device_event to authenticated;
