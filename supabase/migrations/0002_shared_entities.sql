-- Skyro Biller cloud, part 2: payments, customers, products, shared drafts and the company profile, shared by every approved billing computer.
-- Run after 0001_shared_numbering.sql. Same rule as there: only approved devices (is_approved_device()) can read or write.
--
-- Customers, products, drafts and the profile are "last writer wins": each row carries updated_ms, the time of the edit on the computer
-- that made it. A write older than what is stored is ignored, so a computer that was offline cannot overwrite newer work, and a row
-- that comes back to the computer that sent it changes nothing (no echo loop). Payments are never edited.

-- Delivery challans (DC) and numbered proforma invoices (PI) use the same shared numbering as invoices
set search_path = billing;

alter table documents drop constraint if exists documents_kind_check;
alter table documents add constraint documents_kind_check check (kind in ('invoice', 'credit_note', 'debit_note', 'challan', 'proforma'));

create or replace function sync_bump() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.updated_ms <= old.updated_ms then
    return null; -- an older or repeated write: keep what is stored
  end if;
  new.synced_at := now();
  return new;
end $$;

-- ---------- Customers: one directory for every counter ----------
create table if not exists customers (
  id text primary key,
  business_name text not null,
  contact_person text,
  gstin text,
  email text,
  phone text,
  billing_address text not null,
  shipping_address text not null default '',
  state_name text not null,
  state_code text not null,
  pincode text not null,
  payment_terms_days integer not null default 15,
  is_active boolean not null default true,
  updated_ms bigint not null,
  synced_at timestamptz not null default now()
);
-- Two counters cannot both create the same registered party
create unique index if not exists customers_gstin_unique on customers (gstin) where gstin is not null and gstin <> '';

-- ---------- Products: one catalogue, one price ----------
create table if not exists products (
  id text primary key,
  sku text not null unique,
  name text not null,
  brand text,
  description text,
  unit text not null default 'PCS',
  hsn_code text not null,
  gst_rate numeric(5, 2) not null default 18,
  default_price numeric(14, 2) not null default 0,
  search_aliases text,
  stock_qty numeric(14, 3),
  is_active boolean not null default true,
  updated_ms bigint not null,
  synced_at timestamptz not null default now()
);

-- ---------- Payments: seen by every counter, never edited ----------
create table if not exists payments (
  id text primary key,
  invoice_number text not null references documents (number),
  amount numeric(14, 2) not null check (amount > 0),
  paid_on date not null,
  method text not null,
  reference text,
  recorded_by uuid not null default auth.uid() references devices (user_id),
  created_ms bigint not null,
  synced_at timestamptz not null default now()
);
create index if not exists payments_invoice on payments (invoice_number);

-- Same rule as the app's local database: a payment cannot exceed what is still owed after credit and debit notes,
-- and cancelled invoices take none. The invoice row is locked so two counters cannot both take the last rupee.
create or replace function payments_within_outstanding() returns trigger language plpgsql as $$
declare
  v_owed numeric;
begin
  select d.total
         + coalesce((select sum(n.total) from documents n where n.kind = 'debit_note' and n.invoice_id = d.id), 0)
         - coalesce((select sum(n.total) from documents n where n.kind = 'credit_note' and n.invoice_id = d.id), 0)
         - coalesce((select sum(p.amount) from payments p where p.invoice_number = d.number), 0)
    into v_owed
    from documents d
   where d.number = new.invoice_number and d.kind = 'invoice' and d.status = 'issued'
     for update of d;
  if v_owed is null or new.amount > v_owed + 0.005 then
    raise exception 'Payment is more than the outstanding amount';
  end if;
  return new;
end $$;
drop trigger if exists payments_within_outstanding on payments;
create trigger payments_within_outstanding before insert on payments for each row execute function payments_within_outstanding();

-- ---------- Drafts: quotations and parked bills, openable on any counter ----------
create table if not exists drafts (
  draft_id text primary key,
  kind text not null check (kind in ('invoice', 'quotation')),
  is_parked boolean not null default false,
  status text not null default 'draft',
  customer_json jsonb,
  items_json jsonb not null,
  totals_json jsonb not null,
  notes text,
  valid_until text,
  deleted boolean not null default false, -- a deleted draft stays as a marker so other counters remove their copy
  updated_ms bigint not null,
  synced_at timestamptz not null default now()
);

-- ---------- Company profile: one row, so every counter prints the same header and terms ----------
create table if not exists company_profile (
  id integer primary key check (id = 1),
  body jsonb not null,
  updated_ms bigint not null,
  synced_at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['customers', 'products', 'drafts', 'company_profile'] loop
    execute format('drop trigger if exists sync_bump on %I', t);
    execute format('create trigger sync_bump before insert or update on %I for each row execute function sync_bump()', t);
  end loop;
  foreach t in array array['customers', 'products', 'payments', 'drafts', 'company_profile'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists %I on %I', t || '_read', t);
    execute format('create policy %I on %I for select to authenticated using (is_approved_device())', t || '_read', t);
    execute format('drop policy if exists %I on %I', t || '_insert', t);
    execute format('create policy %I on %I for insert to authenticated with check (is_approved_device())', t || '_insert', t);
  end loop;
  -- Everything except payments can be corrected; nothing here is ever deleted
  foreach t in array array['customers', 'products', 'drafts', 'company_profile'] loop
    execute format('drop policy if exists %I on %I', t || '_update', t);
    execute format('create policy %I on %I for update to authenticated using (is_approved_device()) with check (is_approved_device())', t || '_update', t);
  end loop;
end $$;
revoke delete on customers, products, payments, drafts, company_profile from anon, authenticated;

-- Other computers see changes as they happen
do $$
declare t text;
begin
  foreach t in array array['customers', 'products', 'payments', 'drafts', 'company_profile'] loop
    begin
      execute format('alter publication supabase_realtime add table %I', t);
    exception when duplicate_object or undefined_object then null;
    end;
  end loop;
end $$;
