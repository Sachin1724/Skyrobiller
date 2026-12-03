// Shared cloud numbering (supabase/migrations/0001_shared_numbering.sql): sign-in, device approval and the document RPCs.
// The app holds only the project URL and the anon key; row security and is_approved_device() do the protecting.
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

// import.meta.env is missing when scripts/db.check.ts loads db.ts under Node
const env = (import.meta as any).env ?? {};
const URL: string = env.VITE_SUPABASE_URL ?? '';
const KEY: string = env.VITE_SUPABASE_ANON_KEY ?? '';

// Without a project URL the app stays purely local, as before
export const cloudConfigured = !!(URL && KEY);

export type DeviceStatus = 'pending' | 'approved' | 'revoked';

export interface CloudDoc {
  id: string;
  kind: 'invoice' | 'credit_note' | 'debit_note' | 'challan' | 'proforma';
  number: string;
  series: string;
  financial_year: string;
  seq: number;
  issue_date: string;
  invoice_id: string | null;
  customer_name: string;
  total: number;
  status: 'issued' | 'cancelled';
  body: any;
  created_at: string;
}

let client: SupabaseClient | null = null;
const sb = () => (client ??= createClient(URL, KEY, { auth: { persistSession: true, autoRefreshToken: true } }));

// Raw Supabase errors are not plain language; the OWN list in friendlyError lets "Cloud billing:" messages through
const fail = (error: { message: string } | null): void => { if (error) throw new Error(`Cloud billing: ${error.message}`); };

// Signs in, registers this computer on first use (an admin approves it in the dashboard) and returns its status
export async function signIn(email: string, password: string, device: { hostname: string; machineId: string }): Promise<DeviceStatus> {
  const { error } = await sb().auth.signInWithPassword({ email, password });
  if (error) throw new Error(`Cloud billing: ${error.message}`);
  const existing = await deviceStatus();
  if (!existing) {
    const { error: insertError } = await sb().from('devices').insert({ name: device.hostname, machine_id: device.machineId });
    fail(insertError);
  }
  // Best effort: the admin's terminal log must never stop someone signing in
  await sb().rpc('log_device_event', { p_event: 'signed_in', p_detail: { host: device.hostname } });
  return existing ?? 'pending';
}

// Tells the admin this computer is alive (every minute while the app is open and online).
// Best effort: a missed beat must never disturb billing. A different machine id from the registered one is logged by the database.
export async function heartbeat(version: string, machineId: string): Promise<void> {
  await sb().rpc('touch_device', { p_version: version, p_machine_id: machineId });
}

export const cloudFrom = (table: string) => sb().from(table);

// A deleted or issued draft leaves a marker, so other counters drop their copy. Best effort: it needs the draft to have reached the cloud.
export async function tombstoneDraft(draftId: string): Promise<void> {
  await sb().from('drafts').update({ deleted: true, updated_ms: Date.now() }).eq('draft_id', draftId);
}

// Calls back whenever another counter changes a shared table
export function subscribeEntities(onChange: () => void): () => void {
  let channel = sb().channel('entities');
  for (const table of ['customers', 'products', 'payments', 'drafts', 'company_profile']) {
    channel = channel.on('postgres_changes', { event: '*', schema: 'public', table }, onChange);
  }
  channel.subscribe();
  return () => { sb().removeChannel(channel); };
}

export const signOut = () => sb().auth.signOut();

// Who is signed in and what the admin decided; null user means signed out
export async function currentSession(): Promise<{ email: string; status: DeviceStatus | null } | null> {
  const { data } = await sb().auth.getSession();
  const user = data.session?.user;
  return user ? { email: user.email ?? '', status: await deviceStatus() } : null;
}

async function deviceStatus(): Promise<DeviceStatus | null> {
  const { data, error } = await sb().from('devices').select('status').maybeSingle();
  fail(error);
  return (data?.status as DeviceStatus) ?? null;
}

const rpc = async (fn: string, args: object): Promise<CloudDoc> => {
  const { data, error } = await sb().rpc(fn, args);
  fail(error);
  return data as CloudDoc;
};

// Takes the next number of the series and stores the document, atomically. A retry of the same draft returns the first number.
export const issueCloudDocument = (d: { kind: CloudDoc['kind']; series: string; issueDate: string; draftId: string; invoiceId: string | null; customerName: string; total: number; body: object }) =>
  rpc('issue_document', { p_kind: d.kind, p_series: d.series, p_issue_date: d.issueDate, p_draft_id: d.draftId, p_invoice_id: d.invoiceId, p_customer_name: d.customerName, p_total: d.total, p_body: d.body });

// One-time upload of a bill issued before the cloud was connected; keeps its number
export const importCloudDocument = (d: { kind: CloudDoc['kind']; number: string; issueDate: string; draftId: string; invoiceId: string | null; customerName: string; total: number; status: string; body: object }) =>
  rpc('import_document', { p_kind: d.kind, p_number: d.number, p_issue_date: d.issueDate, p_draft_id: d.draftId, p_invoice_id: d.invoiceId, p_customer_name: d.customerName, p_total: d.total, p_status: d.status, p_body: d.body });

// Every document, in pages (the server caps one response at 1000 rows)
export async function listCloudDocuments(): Promise<CloudDoc[]> {
  const all: CloudDoc[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb().from('documents').select('*').order('created_at').range(from, from + 999);
    fail(error);
    all.push(...(data as CloudDoc[]));
    if (!data || data.length < 1000) return all;
  }
}

export async function cloudIdOf(number: string): Promise<string> {
  const { data, error } = await sb().from('documents').select('id').eq('number', number).maybeSingle();
  fail(error);
  if (!data) throw new Error(`Cloud billing: ${number} is not in the cloud yet. Run "Upload old bills" in Settings > Cloud Billing first.`);
  return data.id;
}

export async function cancelCloudDocument(id: string): Promise<void> {
  const { error } = await sb().from('documents').update({ status: 'cancelled' }).eq('id', id);
  fail(error);
}

// The last number used, for the "next invoice" preview
export async function lastCloudSeq(series: string, financialYear: string): Promise<number> {
  const { data, error } = await sb().from('number_series').select('last_seq').eq('series', series).eq('financial_year', financialYear).maybeSingle();
  fail(error);
  return data?.last_seq ?? 0;
}

// Calls back for every document another computer (or this one) creates or changes. Returns the unsubscribe.
export function subscribeDocuments(onDoc: (doc: CloudDoc) => void): () => void {
  const channel = sb().channel('documents')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'documents' }, (p) => { if (p.new && 'id' in p.new) onDoc(p.new as CloudDoc); })
    .subscribe();
  return () => { sb().removeChannel(channel); };
}
