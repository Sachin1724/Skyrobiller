-- Skyro Biller cloud: one shared number series for every billing computer.
-- Invoices (SKY), credit notes (CN) and debit notes (DN) get their numbers here, inside one locked transaction,
-- so two computers can never issue the same number. Online store invoices (SKYW) are numbered by Skyrostore and never come here.
--
-- Each billing computer signs in with its own Supabase Auth account and registers itself as a device.
-- An admin approves it in the dashboard:  update devices set status = 'approved' where name = 'Counter 1';
-- The app holds only the project URL and the anon key. The service key never leaves the dashboard.

set search_path = billing;

create table if not exists devices (
  user_id uuid primary key default auth.uid() references auth.users on delete cascade,
  name text not null,
  machine_id text not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'revoked')),
  created_at timestamptz not null default now()
);
alter table devices enable row level security;
drop policy if exists devices_register on devices;
create policy devices_register on devices for insert to authenticated with check (user_id = auth.uid() and status = 'pending');
drop policy if exists devices_read_own on devices;
create policy devices_read_own on devices for select to authenticated using (user_id = auth.uid());

create or replace function is_approved_device() returns boolean
language sql stable security definer set search_path = billing as $$
  select exists (select 1 from devices where user_id = auth.uid() and status = 'approved');
$$;

-- Last number used, per series and financial year
create table if not exists number_series (
  series text not null,
  financial_year text not null,
  last_seq integer not null default 0,
  primary key (series, financial_year)
);
alter table number_series enable row level security;
drop policy if exists number_series_read on number_series;
create policy number_series_read on number_series for select to authenticated using (is_approved_device());

-- Issued invoices and notes. The full document travels as JSON, as the app stores it locally.
create table if not exists documents (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('invoice', 'credit_note', 'debit_note')),
  number text not null unique check (char_length(number) <= 16), -- CGST Rule 46(b): at most 16 characters
  series text not null,
  financial_year text not null,
  seq integer not null check (seq > 0),
  issue_date date not null,
  invoice_id uuid references documents(id), -- a note points at its invoice
  customer_name text not null default '',
  total numeric(14, 2) not null,
  status text not null default 'issued' check (status in ('issued', 'cancelled')),
  body jsonb not null, -- customer, company, items, totals, notes, due date
  issued_by uuid not null references devices(user_id),
  draft_id text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (series, financial_year, seq),
  unique (issued_by, draft_id) -- a retried issue returns the first number instead of taking a second
);
create index if not exists documents_search on documents (financial_year, kind, issue_date desc);
alter table documents enable row level security;
drop policy if exists documents_read on documents;
create policy documents_read on documents for select to authenticated using (is_approved_device());
-- No insert policy: new documents come only through issue_document / import_document below.
-- Corrections and cancelling are updates; the trigger keeps the number itself permanent.
drop policy if exists documents_update on documents;
create policy documents_update on documents for update to authenticated using (is_approved_device()) with check (is_approved_device());

create or replace function documents_keep_number() returns trigger language plpgsql as $$
begin
  if (new.id, new.kind, new.number, new.series, new.financial_year, new.seq, new.issue_date, new.issued_by, new.draft_id, new.created_at)
     is distinct from (old.id, old.kind, old.number, old.series, old.financial_year, old.seq, old.issue_date, old.issued_by, old.draft_id, old.created_at) then
    raise exception 'The number, date and origin of an issued document cannot be changed';
  end if;
  if old.status = 'cancelled' then
    raise exception 'A cancelled document cannot be changed';
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists documents_keep_number on documents;
create trigger documents_keep_number before update on documents for each row execute function documents_keep_number();
-- Issued documents are never deleted, only cancelled
revoke delete on documents from anon, authenticated;

-- 2026-11-24 -> '2026-27', the same format the app uses
create or replace function financial_year_of(d date) returns text language sql immutable as $$
  select (extract(year from d)::int - case when extract(month from d) < 4 then 1 else 0 end)::text || '-' ||
         lpad(((extract(year from d)::int - case when extract(month from d) < 4 then 1 else 0 end + 1) % 100)::text, 2, '0');
$$;

-- Gives the next number of a series and stores the document, in one transaction.
-- The caller's device comes from its login, never from a parameter.
create or replace function issue_document(
  p_kind text, p_series text, p_issue_date date, p_draft_id text, p_invoice_id uuid,
  p_customer_name text, p_total numeric, p_body jsonb
) returns documents
language plpgsql security definer set search_path = billing as $$
declare
  v_fy text := financial_year_of(p_issue_date);
  v_seq integer;
  v_doc documents;
begin
  if not is_approved_device() then
    raise exception 'This computer is not approved for billing yet';
  end if;
  if p_series !~ '^[A-Z0-9]{1,3}$' then
    raise exception 'Series must be 1 to 3 letters or digits';
  end if;

  -- Lock the series row first: every issue in this series waits its turn from here on
  insert into number_series (series, financial_year) values (p_series, v_fy) on conflict do nothing;
  select last_seq + 1 into v_seq from number_series where series = p_series and financial_year = v_fy for update;

  -- A retry of a draft that already went through gets its first number back
  select * into v_doc from documents where issued_by = auth.uid() and draft_id = p_draft_id;
  if found then
    return v_doc;
  end if;

  update number_series set last_seq = v_seq where series = p_series and financial_year = v_fy;
  insert into documents (kind, number, series, financial_year, seq, issue_date, invoice_id, customer_name, total, body, issued_by, draft_id)
  values (p_kind, p_series || '/' || v_fy || '/' || lpad(v_seq::text, 4, '0'), p_series, v_fy, v_seq, p_issue_date, p_invoice_id,
          coalesce(p_customer_name, ''), p_total, p_body, auth.uid(), p_draft_id)
  returning * into v_doc;
  return v_doc;
end $$;

-- One-time upload of documents a computer issued before the cloud was connected, keeping their numbers.
-- Moves the series forward so the next cloud number follows them.
create or replace function import_document(
  p_kind text, p_number text, p_issue_date date, p_draft_id text, p_invoice_id uuid,
  p_customer_name text, p_total numeric, p_status text, p_body jsonb
) returns documents
language plpgsql security definer set search_path = billing as $$
declare
  v_series text := split_part(p_number, '/', 1);
  v_fy text := split_part(p_number, '/', 2);
  v_seq integer := nullif(split_part(p_number, '/', 3), '')::integer;
  v_doc documents;
begin
  if not is_approved_device() then
    raise exception 'This computer is not approved for billing yet';
  end if;
  if v_fy <> financial_year_of(p_issue_date) or v_seq is null then
    raise exception 'Number % does not match its date', p_number;
  end if;

  insert into number_series (series, financial_year) values (v_series, v_fy) on conflict do nothing;
  perform 1 from number_series where series = v_series and financial_year = v_fy for update;

  select * into v_doc from documents where number = p_number;
  if found then
    if v_doc.issued_by = auth.uid() and v_doc.draft_id = p_draft_id then
      return v_doc; -- already uploaded
    end if;
    raise exception 'Number % is already used by another computer', p_number;
  end if;

  update number_series set last_seq = greatest(last_seq, v_seq) where series = v_series and financial_year = v_fy;
  insert into documents (kind, number, series, financial_year, seq, issue_date, invoice_id, customer_name, total, status, body, issued_by, draft_id)
  values (p_kind, p_number, v_series, v_fy, v_seq, p_issue_date, p_invoice_id, coalesce(p_customer_name, ''), p_total,
          coalesce(p_status, 'issued'), p_body, auth.uid(), p_draft_id)
  returning * into v_doc;
  return v_doc;
end $$;

revoke execute on function issue_document, import_document from public, anon;
grant execute on function issue_document, import_document to authenticated;

-- Other computers see new and changed documents as they happen
do $$ begin
  alter publication supabase_realtime add table documents;
exception when duplicate_object or undefined_object then null;
end $$;
