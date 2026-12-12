// Shared cloud numbering (supabase/migrations/0001_shared_numbering.sql): sign-in, device approval and the document RPCs.
// The app holds only the project URL and the anon key; row security and is_approved_device() do the protecting.
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { decodeSetupCode } from './setupCode.ts';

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

let client: SupabaseClient<any, 'billing'> | null = null;
const sb = () => (client ??= createClient(URL, KEY, { db: { schema: 'billing' }, auth: { persistSession: true, autoRefreshToken: true } }));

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

// First use of a setup code from the admin's Terminals page: sign in, claim this computer, then swap the password for a random
// one that no person ever sees (kept OS-encrypted by the main process). Claim comes before the swap: if the swap fails the code
// still works, on this computer only, so the operator can simply try again.
export async function setupWithCode(code: string, device: { hostname: string; machineId: string }): Promise<DeviceStatus> {
  const { email, password } = decodeSetupCode(code);
  const { error } = await sb().auth.signInWithPassword({ email, password });
  if (error) throw new Error('Cloud billing: This setup code was not accepted. It may already be used or reset. Ask the owner for a new one in Terminals.');
  const { data: status, error: claimError } = await sb().rpc('claim_device', { p_machine_id: device.machineId, p_host: device.hostname });
  if (claimError) { await sb().auth.signOut(); throw new Error(`Cloud billing: ${claimError.message}`); }
  if (status === 'mismatch') {
    await sb().auth.signOut();
    throw new Error('Cloud billing: This login belongs to another computer. Ask the owner to reset it in Terminals.');
  }
  if (status === null) { await sb().auth.signOut(); throw new Error('Cloud billing: This login is not a billing terminal. Ask the owner for a new setup code.'); }

  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const fresh = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  // Stored before the swap, so a crash in between never leaves a password nobody has
  if (!(await window.electronAPI.secretSave(JSON.stringify({ email, password: fresh })))) {
    await sb().auth.signOut();
    throw new Error('Cloud billing: This computer cannot store the login safely. Ask the owner to reset it, then try again on a Windows account that can.');
  }
  const { error: swapError } = await sb().auth.updateUser({ password: fresh });
  if (swapError) {
    await window.electronAPI.secretClear();
    await sb().auth.signOut();
    throw new Error('Cloud billing: This computer was linked but the setup did not finish. Paste the same code again to try once more.');
  }
  await sb().rpc('log_device_event', { p_event: 'signed_in', p_detail: { host: device.hostname } });
  return status as DeviceStatus;
}

// After the session is gone (refresh token expired or revoked), sign in again with the stored login. A refusal means the owner
// reset this login, so the stored copy is dropped and the setup-code form comes back. A network failure keeps it for next time.
async function silentSignIn(): Promise<boolean> {
  const raw = await window.electronAPI?.secretLoad().catch(() => null);
  if (!raw) return false;
  try {
    const { email, password } = JSON.parse(raw);
    const { error } = await sb().auth.signInWithPassword({ email, password });
    if (!error) return true;
    if ((error.status ?? 0) >= 400 && (error.status ?? 0) < 500) await window.electronAPI.secretClear();
  } catch { await window.electronAPI.secretClear(); }
  return false;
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
    channel = channel.on('postgres_changes', { event: '*', schema: 'billing', table }, onChange);
  }
  channel.subscribe();
  return () => { sb().removeChannel(channel); };
}

// Signing out also drops the stored login, so a setup code is needed again (the owner resets it in Terminals)
export const signOut = async () => { await window.electronAPI?.secretClear().catch(() => {}); return sb().auth.signOut(); };

// Who is signed in and what the admin decided; null user means signed out
export async function currentSession(): Promise<{ email: string; status: DeviceStatus | null } | null> {
  let { data } = await sb().auth.getSession();
  if (!data.session && (await silentSignIn())) data = (await sb().auth.getSession()).data;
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
    .on('postgres_changes', { event: '*', schema: 'billing', table: 'documents' }, (p) => { if (p.new && 'id' in p.new) onDoc(p.new as CloudDoc); })
    .subscribe();
  return () => { sb().removeChannel(channel); };
}
