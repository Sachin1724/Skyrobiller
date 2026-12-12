// Cloud billing through the Skyrostore backend (/biller/*). The backend issues the numbers, so counters never clash.
// Every call goes through the Electron main process, which holds this computer's terminal token; nothing here ever sees it.
import { decodeSetupCode } from './setupCode.ts';
import type { DocKind } from './numbering.ts';

// Whether a login is stored. Read once at start (loadCloudLogin) and kept in step by setup and sign-out; scripts/db.check.ts never loads it, so it stays local-only there.
export let cloudConfigured = false;
export async function loadCloudLogin(): Promise<void> {
  cloudConfigured = !!(await window.electronAPI?.cloudHasLogin?.().catch(() => false));
}

export type DeviceStatus = 'pending' | 'approved' | 'revoked';

export interface Terminal {
  id: string;
  number: number;
  name: string;
  status: DeviceStatus;
  series: Record<DocKind, string>; // this counter's offline series: S03, C03, D03, L03, P03
}

export interface CloudDoc {
  id: string;
  kind: DocKind;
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

// `outage` means the backend could not answer (no network, or 5xx): the login is still good and offline billing may carry on.
// Anything else (a refused number, a bad request) is the backend saying no.
export class CloudError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(`Cloud billing: ${message}`);
    this.status = status;
  }
  get outage() { return this.status === 0 || this.status >= 500; }
}

export async function cloudCall<T = any>(path: string, method: 'GET' | 'POST' = 'GET', body?: unknown): Promise<T> {
  const res = await window.electronAPI.cloudFetch({ path, method, body });
  if (res.status === 401) {
    // Unknown or revoked token: the owner reset or removed this computer. Drop the login so the setup-code form returns.
    await window.electronAPI.cloudClearLogin();
    cloudConfigured = false;
  }
  if (res.error !== undefined || res.status < 200 || res.status >= 300) throw new CloudError(res.error ?? `The billing server replied ${res.status}.`, res.status);
  return res.data as T;
}

export const isOutage = (e: unknown): boolean => e instanceof CloudError && e.outage;

// First use of a setup code from the admin's Terminals page. The main process keeps the token it gets back; the computer is approved at once.
export async function setupWithCode(code: string, device: { hostname: string; machineId: string; appVersion?: string }): Promise<DeviceStatus> {
  const { url, code: oneTime } = decodeSetupCode(code);
  const res = await window.electronAPI.cloudSetup({ url, body: { code: oneTime, machine_id: device.machineId, host: device.hostname, app_version: device.appVersion ?? '' } });
  if (res.status !== 200) throw new CloudError(res.error ?? 'This setup code was not accepted.', res.status);
  cloudConfigured = true;
  cloudCall('/biller/events', 'POST', { event: 'signed_in', detail: { host: device.hostname } }).catch(() => undefined); // for the admin's log; never blocks setup
  return (res.data.terminal as Terminal).status;
}

// Signing out drops the stored login, so a setup code is needed again (the owner resets it in Terminals)
export const signOut = async () => { await window.electronAPI?.cloudClearLogin(); cloudConfigured = false; };

// This computer's terminal and what the owner decided; null means no login (or the owner removed it)
export async function currentSession(): Promise<Terminal | null> {
  if (!cloudConfigured) return null;
  try {
    return (await cloudCall<{ terminal: Terminal }>('/biller/me')).terminal;
  } catch (e) {
    if (e instanceof CloudError && e.status === 401) return null;
    throw e;
  }
}

// Tells the admin this computer is alive (every minute while the app is open and online); returns what the owner decided.
export async function heartbeat(version: string, machineId: string): Promise<DeviceStatus> {
  return (await cloudCall<{ terminal: Terminal }>('/biller/heartbeat', 'POST', { app_version: version, machine_id: machineId })).terminal.status;
}

// ---------- Shared tables (customers, products, payments, drafts, company_profile) ----------

export const EPOCH = '1970-01-01T00:00:00Z';
export const PUSH_MAX = 200; // rows per push call

export const cloudPull = (table: string, since: string) =>
  cloudCall<{ rows: Record<string, any>[]; cursor: string; more: boolean }>(`/biller/sync/${table}?since=${encodeURIComponent(since)}`);

// `rejected` rows can never go up (duplicate SKU, payment over the balance); the rest was applied or older than the stored row.
export const cloudPush = (table: string, rows: Record<string, unknown>[]) =>
  cloudCall<{ applied: number; ignored: number; rejected: { key: string; code: string; message: string }[] }>(`/biller/sync/${table}`, 'POST', { rows });

// A deleted or issued draft leaves a marker, so other counters drop their copy. Best effort.
export async function tombstoneDraft(draftId: string): Promise<void> {
  await cloudPush('drafts', [{ draft_id: draftId, kind: 'invoice', is_parked: false, status: 'draft', items_json: [], totals_json: {}, deleted: true, updated_ms: Date.now() }]);
}

// ---------- Documents ----------

type DocInput = { kind: DocKind; issueDate: string; draftId: string; invoiceId: string | null; customerName: string; total: number; body: object };

// Takes the next number of the series and stores the document, atomically. A retry of the same draft returns the first number.
export const issueCloudDocument = async (d: DocInput & { series: string }) =>
  (await cloudCall<{ document: CloudDoc }>('/biller/documents', 'POST', {
    kind: d.kind, series: d.series, issue_date: d.issueDate, draft_id: d.draftId, invoice_id: d.invoiceId, customer_name: d.customerName, total: d.total, body: d.body,
  })).document;

// Upload of a bill the counter numbered itself, keeping its number: offline bills, and bills from before the cloud was connected.
// A note against an invoice the backend has no id for yet names it by number.
export const importCloudDocument = async (d: DocInput & { number: string; status: string; invoiceNumber?: string | null }) =>
  (await cloudCall<{ document: CloudDoc }>('/biller/documents/import', 'POST', {
    kind: d.kind, number: d.number, issue_date: d.issueDate, draft_id: d.draftId, invoice_id: d.invoiceId, invoice_number: d.invoiceNumber ?? null,
    customer_name: d.customerName, total: d.total, status: d.status, body: d.body,
  })).document;

// Documents the backend changed at or after `since`, all pages. Pass the returned cursor next time; the last document is read again, so applying must be idempotent.
export async function listCloudDocuments(since = EPOCH): Promise<{ documents: CloudDoc[]; cursor: string }> {
  const documents: CloudDoc[] = [];
  let cursor = since;
  for (;;) {
    const page = await cloudCall<{ documents: CloudDoc[]; cursor: string; more: boolean }>(`/biller/documents?since=${encodeURIComponent(cursor)}`);
    documents.push(...page.documents);
    cursor = page.cursor;
    if (!page.more) return { documents, cursor };
  }
}

export const cancelCloudDocument = async (id: string): Promise<void> => { await cloudCall(`/biller/documents/${encodeURIComponent(id)}/cancel`, 'POST'); };

// The last number used, for the "next invoice" preview
export async function lastCloudSeq(series: string, financialYear: string): Promise<number> {
  return (await cloudCall<{ last_seq: number }>(`/biller/series/${encodeURIComponent(series)}/${encodeURIComponent(financialYear)}`)).last_seq;
}
