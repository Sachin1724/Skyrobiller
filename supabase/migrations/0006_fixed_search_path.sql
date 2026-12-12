-- The remaining helper and trigger functions get a fixed search_path too (Supabase security advisor 0011),
-- so no caller's search_path can make them resolve a name outside the billing schema.
set search_path = billing;

alter function documents_keep_number() set search_path = billing;
alter function financial_year_of(date) set search_path = billing;
alter function payments_within_outstanding() set search_path = billing;
alter function sync_bump() set search_path = billing;
