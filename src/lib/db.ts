// Renderer-side access to the local SQLite database over the IPC bridge.
// Type-only imports here: scripts/db.check.ts loads this file directly under Node.
import type { InvoiceLine, InvoiceTotals, InvoiceExtras } from './gst';
import type { Company } from '../store/useSystemStore';
import { cloudConfigured, tombstoneDraft, issueCloudDocument, importCloudDocument, listCloudDocuments, cancelCloudDocument, lastCloudSeq, isOutage, CloudError, EPOCH, type CloudDoc, type Terminal } from './cloud.ts';
import { formatNumber, localSeq, offlineSeriesFor, type DocKind } from './numbering.ts';

export interface Product {
  id: string;
  sku: string;
  name: string;
  brand: string;
  description: string;
  unit: string;
  hsnCode: string;
  gstRate: number;
  defaultPrice: number;
  searchAliases: string; // comma-separated
  stockQty?: number | null; // from Skyrostore; null when never synced
}

export interface Customer {
  id: string;
  businessName: string;
  contactPerson: string;
  gstin: string; // empty for unregistered (B2C) customers
  email: string;
  phone: string;
  billingAddress: string;
  stateCode: string;
  stateName: string;
  pincode: string;
  paymentTermsDays: number;
}

export type DraftKind = 'invoice' | 'quotation';
export type QuotationStatus = 'draft' | 'sent' | 'accepted' | 'declined' | 'converted';

// An invoice draft, a parked invoice, or a quotation: all are editable documents without a GST number.
// Money received while the invoice is still being made; recorded as a payment when it is issued
export interface DraftPayment { status: 'unpaid' | 'partial' | 'paid'; amount: number; paidOn: string; method: string; payer: string; ref: string }
export const NO_PAYMENT: DraftPayment = { status: 'unpaid', amount: 0, paidOn: '', method: 'UPI', payer: '', ref: '' };

export interface Draft {
  draftId: string;
  kind: DraftKind;
  isParked: boolean;
  customer: Customer | null;
  items: InvoiceLine[];
  total: number;
  payment: DraftPayment; // kept in totals_json, so no column of its own
  extras: InvoiceExtras; // ship-to, PO, e-way bill and the like; also in totals_json
  notes: string;
  validUntil: string; // quotations only, YYYY-MM-DD
  status: QuotationStatus; // quotations only
  updatedAt: number;
}

export interface Invoice {
  id: string;
  invoiceNumber: string;
  financialYear: string;
  issueDate: string;
  dueDate: string;
  customer: Customer;
  company: Company;
  items: InvoiceLine[];
  totals: InvoiceTotals;
  total: number;
  notes: string;
  status: 'issued' | 'cancelled';
  paid: number;
  credited: number; // total of credit notes against this invoice
  debited: number; // total of debit notes against this invoice
  paymentReferences?: string;
  deletedAt?: number; // set while the invoice is in the Recycle Bin
}

// Credit and debit notes share a shape; only the number and the direction differ
export interface Note {
  id: string;
  issueDate: string;
  invoiceId: string;
  invoiceNumber: string;
  invoiceDate: string;
  invoiceTotal: number; // value of the original invoice, for GSTR-1 (B2C Large is decided on it)
  customer: Customer;
  company: Company;
  items: InvoiceLine[];
  totals: InvoiceTotals;
  total: number;
  reason: string;
}
export interface CreditNote extends Note { creditNumber: string }
export interface DebitNote extends Note { debitNumber: string }

export interface Payment {
  id: string;
  invoiceId: string;
  invoiceNumber: string;
  customerName: string;
  amount: number;
  paidOn: string;
  method: string;
  reference: string;
}

type Statement = { sql: string; params?: unknown[] };

async function query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  const res = await window.electronAPI.dbQuery<T>(sql, params as any[]);
  if (!res.success) throw new Error(res.error);
  return res.rows ?? [];
}

async function batch(statements: Statement[]): Promise<void> {
  const res = await window.electronAPI.dbBatch(statements as any);
  if (!res.success) throw new Error(res.error);
}

const execute = (sql: string, params: unknown[] = []) => batch([{ sql, params }]);

// Indian financial year (April to March) for a YYYY-MM-DD date, e.g. 2026-11-14 -> "2026-27"
export function financialYearOf(isoDate: string): string {
  const [y, m] = isoDate.split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

// ---------- Products ----------

// Every whitespace-separated word must appear somewhere in the haystack ("f405 speedy" finds the SpeedyBee F405).
// ponytail: LIKE scan, sql.js ships without FTS5; fine to ~50k rows, switch to FTS5 if search lags
function wordFilter(haystack: string, q: string) {
  const words = q.trim().split(/\s+/).filter(Boolean);
  return {
    where: words.map(() => `${haystack} LIKE ?`).join(' AND ') || '1',
    params: words.map((w) => `%${w}%`),
  };
}

const PRODUCT_COLS = `id, sku, name, coalesce(brand,'') AS brand, coalesce(description,'') AS description, unit,
  hsn_code AS hsnCode, gst_rate AS gstRate, default_price AS defaultPrice, coalesce(search_aliases,'') AS searchAliases, stock_qty AS stockQty`;

export function searchProducts(q: string, limit = 200): Promise<Product[]> {
  const f = wordFilter(`(sku || ' ' || name || ' ' || coalesce(brand,'') || ' ' || coalesce(search_aliases,''))`, q);
  return query<Product>(
    `SELECT ${PRODUCT_COLS} FROM local_products WHERE is_active = 1 AND ${f.where}
     ORDER BY sku LIKE ? DESC, name LIMIT ?`,
    [...f.params, `${q.trim()}%`, limit],
  );
}

export function saveProduct(p: Omit<Product, 'id'> & { id?: string }): Promise<void> {
  return execute(
    `INSERT INTO local_products (id, sku, name, brand, description, unit, hsn_code, gst_rate, default_price, search_aliases, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET sku=excluded.sku, name=excluded.name, brand=excluded.brand, description=excluded.description,
       unit=excluded.unit, hsn_code=excluded.hsn_code, gst_rate=excluded.gst_rate, default_price=excluded.default_price,
       search_aliases=excluded.search_aliases, updated_at=excluded.updated_at`,
    [p.id ?? crypto.randomUUID(), p.sku, p.name, p.brand, p.description, p.unit, p.hsnCode, p.gstRate, p.defaultPrice, p.searchAliases, Date.now()],
  );
}

// Bulk import: one transaction, so a bad row imports nothing. An existing SKU is updated, not duplicated.
export function importProducts(rows: Omit<Product, 'id'>[]): Promise<void> {
  const now = Date.now();
  return batch(rows.map((p) => ({
    sql: `INSERT INTO local_products (id, sku, name, brand, description, unit, hsn_code, gst_rate, default_price, search_aliases, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(sku) DO UPDATE SET name=excluded.name, brand=excluded.brand, description=excluded.description, unit=excluded.unit,
            hsn_code=excluded.hsn_code, gst_rate=excluded.gst_rate, default_price=excluded.default_price,
            search_aliases=excluded.search_aliases, updated_at=excluded.updated_at`,
    params: [crypto.randomUUID(), p.sku, p.name, p.brand, p.description, p.unit, p.hsnCode, p.gstRate, p.defaultPrice, p.searchAliases, now],
  })));
}

// Catalogue from the online store: new SKUs are added, known ones get the store's name, price, GST rate and stock.
// An empty HSN from the store never wipes one typed here.
export function syncStoreProducts(rows: (Omit<Product, 'id'> & { stockQty: number | null })[]): Promise<void> {
  const now = Date.now();
  return batch(rows.map((p) => ({
    sql: `INSERT INTO local_products (id, sku, name, brand, description, unit, hsn_code, gst_rate, default_price, search_aliases, stock_qty, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(sku) DO UPDATE SET name=excluded.name, gst_rate=excluded.gst_rate, default_price=excluded.default_price, stock_qty=excluded.stock_qty,
            hsn_code=CASE WHEN excluded.hsn_code <> '' THEN excluded.hsn_code ELSE hsn_code END, updated_at=excluded.updated_at`,
    params: [crypto.randomUUID(), p.sku, p.name, p.brand, p.description, p.unit, p.hsnCode, p.gstRate, p.defaultPrice, p.searchAliases, p.stockQty, now],
  })));
}

// The only path that changes a catalogue price from the invoice editor; always behind an explicit confirm.
export function updateProductPrice(id: string, price: number): Promise<void> {
  return execute(`UPDATE local_products SET default_price = ?, updated_at = ? WHERE id = ?`, [price, Date.now(), id]);
}

// ---------- Customers ----------

const CUSTOMER_COLS = `id, business_name AS businessName, coalesce(contact_person,'') AS contactPerson, coalesce(gstin,'') AS gstin,
  coalesce(email,'') AS email, coalesce(phone,'') AS phone, billing_address AS billingAddress, state_code AS stateCode,
  state_name AS stateName, pincode, payment_terms_days AS paymentTermsDays`;

export function searchCustomers(q: string, limit = 200): Promise<Customer[]> {
  const f = wordFilter(`(business_name || ' ' || coalesce(contact_person,'') || ' ' || coalesce(gstin,'') || ' ' || coalesce(phone,''))`, q);
  return query<Customer>(
    `SELECT ${CUSTOMER_COLS} FROM local_customers WHERE is_active = 1 AND ${f.where} ORDER BY business_name LIMIT ?`,
    [...f.params, limit],
  );
}

export function saveCustomer(c: Omit<Customer, 'id'> & { id?: string }): Promise<void> {
  return execute(
    `INSERT INTO local_customers (id, business_name, contact_person, gstin, email, phone, billing_address, state_name, state_code, pincode, payment_terms_days, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET business_name=excluded.business_name, contact_person=excluded.contact_person, gstin=excluded.gstin,
       email=excluded.email, phone=excluded.phone, billing_address=excluded.billing_address, state_name=excluded.state_name,
       state_code=excluded.state_code, pincode=excluded.pincode, payment_terms_days=excluded.payment_terms_days, updated_at=excluded.updated_at`,
    [c.id ?? crypto.randomUUID(), c.businessName, c.contactPerson, c.gstin || null, c.email, c.phone, c.billingAddress, c.stateName, c.stateCode, c.pincode, c.paymentTermsDays, Date.now()],
  );
}

// Bulk import in one transaction. A row whose GSTIN is already saved is skipped, so re-importing a file adds no duplicates
// for registered customers. Unregistered rows have no such key and are always added.
export function importCustomers(rows: Omit<Customer, 'id'>[]): Promise<void> {
  const now = Date.now();
  return batch(rows.map((c) => ({
    sql: `INSERT INTO local_customers (id, business_name, contact_person, gstin, email, phone, billing_address, state_name, state_code, pincode, payment_terms_days, updated_at)
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
          WHERE NOT EXISTS (SELECT 1 FROM local_customers WHERE gstin = ?)`,
    params: [crypto.randomUUID(), c.businessName, c.contactPerson, c.gstin || null, c.email, c.phone, c.billingAddress, c.stateName, c.stateCode, c.pincode, c.paymentTermsDays, now, c.gstin || null],
  })));
}

// ---------- Drafts, parked invoices, quotations ----------

interface DraftRow {
  draft_id: string;
  kind: DraftKind;
  is_parked: number;
  customer_json: string | null;
  items_json: string;
  totals_json: string;
  notes: string | null;
  valid_until: string | null;
  status: QuotationStatus;
  updated_at: number;
}

const toDraft = (r: DraftRow): Draft => ({
  draftId: r.draft_id,
  kind: r.kind,
  isParked: r.is_parked === 1,
  customer: r.customer_json ? JSON.parse(r.customer_json) : null,
  items: JSON.parse(r.items_json),
  total: JSON.parse(r.totals_json).total ?? 0,
  payment: { ...NO_PAYMENT, ...JSON.parse(r.totals_json).payment },
  extras: JSON.parse(r.totals_json).extras ?? {},
  notes: r.notes ?? '',
  validUntil: r.valid_until ?? '',
  status: r.status,
  updatedAt: r.updated_at,
});

export const newDraftId = (kind: DraftKind) =>
  `${kind === 'quotation' ? 'Q' : 'D'}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

export async function listDrafts(kind: DraftKind, parkedOnly = false): Promise<Draft[]> {
  const rows = await query<DraftRow>(
    `SELECT * FROM local_drafts WHERE kind = ? ${parkedOnly ? 'AND is_parked = 1' : ''} ORDER BY updated_at DESC`,
    [kind],
  );
  return rows.map(toDraft);
}

export async function getDraft(draftId: string): Promise<Draft | null> {
  const rows = await query<DraftRow>(`SELECT * FROM local_drafts WHERE draft_id = ?`, [draftId]);
  return rows[0] ? toDraft(rows[0]) : null;
}

export function saveDraft(d: Omit<Draft, 'updatedAt' | 'payment' | 'extras'> & { payment?: DraftPayment; extras?: InvoiceExtras }): Promise<void> {
  const now = Date.now();
  return execute(
    `INSERT INTO local_drafts (draft_id, kind, is_parked, customer_json, items_json, totals_json, notes, valid_until, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(draft_id) DO UPDATE SET is_parked=excluded.is_parked, customer_json=excluded.customer_json,
       items_json=excluded.items_json, totals_json=excluded.totals_json, notes=excluded.notes,
       valid_until=excluded.valid_until, status=excluded.status, updated_at=excluded.updated_at`,
    [d.draftId, d.kind, d.isParked ? 1 : 0, d.customer ? JSON.stringify(d.customer) : null, JSON.stringify(d.items),
      JSON.stringify({ total: d.total, payment: d.payment ?? NO_PAYMENT, extras: d.extras ?? {} }), d.notes, d.validUntil || null, d.status, now, now],
  );
}

export function setQuotationStatus(draftId: string, status: QuotationStatus): Promise<void> {
  return execute(`UPDATE local_drafts SET status = ?, updated_at = ? WHERE draft_id = ?`, [status, Date.now(), draftId]);
}

export function deleteDraft(draftId: string): Promise<void> {
  if (cloudConfigured) tombstoneDraft(draftId).catch(() => undefined);
  return execute(`DELETE FROM local_drafts WHERE draft_id = ?`, [draftId]);
}

// ---------- Issued invoices ----------

interface InvoiceRow {
  id: string;
  invoice_number: string;
  financial_year: string;
  issue_date: string;
  due_date: string;
  customer_json: string;
  company_json: string;
  items_json: string;
  totals_json: string;
  total: number;
  notes: string | null;
  status: Invoice['status'];
  paid: number;
  credited: number;
  debited: number;
  payment_references?: string | null;
  deleted_at?: number | null;
}

const toInvoice = (r: InvoiceRow): Invoice => ({
  id: r.id,
  invoiceNumber: r.invoice_number,
  financialYear: r.financial_year,
  issueDate: r.issue_date,
  dueDate: r.due_date,
  customer: JSON.parse(r.customer_json),
  company: JSON.parse(r.company_json),
  items: JSON.parse(r.items_json),
  totals: JSON.parse(r.totals_json),
  total: r.total,
  notes: r.notes ?? '',
  status: r.status,
  paid: r.paid,
  credited: r.credited,
  debited: r.debited,
  paymentReferences: r.payment_references ?? '',
  deletedAt: r.deleted_at ?? undefined,
});

const INVOICE_SELECT = `SELECT i.*,
    coalesce((SELECT sum(amount) FROM local_payments p WHERE p.invoice_id = i.id), 0) AS paid,
    coalesce((SELECT sum(total) FROM local_credit_notes c WHERE c.invoice_id = i.id), 0) AS credited,
    coalesce((SELECT sum(total) FROM local_debit_notes d WHERE d.invoice_id = i.id), 0) AS debited,
    coalesce((SELECT group_concat(coalesce(p.reference, '') || ' ' || coalesce(p.method, ''), ' ') FROM local_payments p WHERE p.invoice_id = i.id), '') AS payment_references
  FROM local_invoices i`;

export async function listInvoices(range?: { from: string; to: string }): Promise<Invoice[]> {
  const rows = await query<InvoiceRow>(
    `${INVOICE_SELECT} WHERE i.deleted_at IS NULL ${range ? 'AND i.issue_date BETWEEN ? AND ?' : ''} ORDER BY i.financial_year DESC, i.seq DESC`,
    range ? [range.from, range.to] : [],
  );
  return rows.map(toInvoice);
}

// Recycle Bin. Everything else (lists, reports, GSTR-1, dashboard) goes through listInvoices, which hides these.
export async function listTrashedInvoices(): Promise<Invoice[]> {
  const rows = await query<InvoiceRow>(`${INVOICE_SELECT} WHERE i.deleted_at IS NOT NULL ORDER BY i.deleted_at DESC`);
  return rows.map(toInvoice);
}

// The row, its payments and its number stay; the number is never reused (next number is max(seq) + 1).
export const trashInvoice = (id: string) => execute(`UPDATE local_invoices SET deleted_at = ? WHERE id = ?`, [Date.now(), id]);
export const restoreInvoice = (id: string) => execute(`UPDATE local_invoices SET deleted_at = NULL WHERE id = ?`, [id]);

// Turns a draft into an issued invoice with the next consecutive number of its financial year.
// The invoice reuses the draft's id as primary key, so a retried or double-clicked issue fails instead of creating a second invoice.
// Without a cloud login numbers come from this computer's database; with one, the backend's series assigns them,
// and while the backend cannot be reached this counter's own offline series does (see issueDoc).
export async function issueInvoice(input: IssueInput): Promise<Invoice> {
  if (!cloudConfigured) return issueInvoiceLocal(input);
  const doc = await issueDoc({
    kind: 'invoice', series: input.company.invoicePrefix, issueDate: input.issueDate, draftId: input.draftId,
    customerName: input.customer.businessName, total: input.totals.total,
    body: { customer: input.customer, company: input.company, items: input.items, totals: input.totals, notes: input.notes, dueDate: input.dueDate },
  });
  await execute(`DELETE FROM local_drafts WHERE draft_id = ?`, [input.draftId]);
  tombstoneDraft(input.draftId).catch(() => undefined);
  return getInvoice(doc.id);
}

interface IssueInput {
  draftId: string;
  customer: Customer;
  company: Company;
  items: InvoiceLine[];
  totals: InvoiceTotals;
  notes: string;
  issueDate: string;
  dueDate: string;
}

async function issueInvoiceLocal(input: IssueInput): Promise<Invoice> {
  const fy = financialYearOf(input.issueDate);
  await batch([
    {
      sql: `INSERT INTO local_invoices (id, invoice_number, financial_year, seq, issue_date, due_date, customer_id, customer_name,
              customer_json, company_json, items_json, totals_json, total, notes, created_at)
            SELECT ?, ? || '/' || ? || '/' || printf('%04d', coalesce(max(seq), 0) + 1), ?, coalesce(max(seq), 0) + 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            FROM local_invoices WHERE financial_year = ? AND seq < 1000000`,
      params: [input.draftId, input.company.invoicePrefix, fy, fy, input.issueDate, input.dueDate, input.customer.id,
        input.customer.businessName, JSON.stringify(input.customer), JSON.stringify(input.company), JSON.stringify(input.items),
        JSON.stringify(input.totals), input.totals.total, input.notes, Date.now(), fy],
    },
    { sql: `DELETE FROM local_drafts WHERE draft_id = ?`, params: [input.draftId] },
  ]);
  const rows = await query<InvoiceRow>(`${INVOICE_SELECT} WHERE i.id = ?`, [input.draftId]);
  return toInvoice(rows[0]);
}

// Updates an issued invoice's customer, items, totals, notes or due date while preserving its permanent invoice number and sequence.
export function updateInvoice(input: {
  id: string;
  customer: Customer;
  items: InvoiceLine[];
  totals: InvoiceTotals;
  notes: string;
  dueDate: string;
}): Promise<void> {
  return execute(
    `UPDATE local_invoices
     SET customer_id = ?, customer_name = ?, customer_json = ?, items_json = ?, totals_json = ?, total = ?, notes = ?, due_date = ?
     WHERE id = ? AND status = 'issued'`,
    [
      input.customer.id,
      input.customer.businessName,
      JSON.stringify(input.customer),
      JSON.stringify(input.items),
      JSON.stringify(input.totals),
      input.totals.total,
      input.notes,
      input.dueDate,
      input.id,
    ],
  );
}

// The number the next issued invoice will get, for the confirmation sheet. The real number is assigned inside the INSERT.
export async function nextInvoiceNumber(prefix: string, issueDate: string): Promise<string> {
  const fy = financialYearOf(issueDate);
  if (cloudConfigured) {
    try {
      return formatNumber(prefix, fy, (await lastCloudSeq(prefix, fy)) + 1);
    } catch (e) {
      if (!isOutage(e)) throw e;
      return nextOfflineNumber('invoice', fy, e);
    }
  }
  const [row] = await query<{ next: number }>(`SELECT coalesce(max(seq), 0) + 1 AS next FROM local_invoices WHERE financial_year = ? AND seq < 1000000`, [fy]);
  return `${prefix}/${fy}/${String(row.next).padStart(4, '0')}`;
}

// The number stays used and the record stays in place; only the status changes.
export async function cancelInvoice(id: string): Promise<void> {
  if (cloudConfigured) await cancelInCloud((await getInvoice(id)).invoiceNumber);
  return execute(`UPDATE local_invoices SET status = 'cancelled' WHERE id = ?`, [id]);
}

// ---------- Delivery challans and proforma invoices ----------

export type OtherKind = 'challan' | 'proforma';
export interface OtherDoc {
  id: string; kind: OtherKind; number: string; issueDate: string; customer: Customer; company: Company;
  items: InvoiceLine[]; totals: InvoiceTotals; total: number; notes: string; status: 'issued' | 'cancelled';
}
const OTHER_SERIES: Record<OtherKind, string> = { challan: 'DC', proforma: 'PI' };

const toOther = (r: any): OtherDoc => ({
  id: r.id, kind: r.kind, number: r.number, issueDate: r.issue_date, customer: JSON.parse(r.customer_json), company: JSON.parse(r.company_json),
  items: JSON.parse(r.items_json), totals: JSON.parse(r.totals_json), total: r.total, notes: r.notes ?? '', status: r.status,
});

export async function listOtherDocs(): Promise<OtherDoc[]> {
  return (await query<any>(`SELECT * FROM local_other_docs ORDER BY created_at DESC`)).map(toOther);
}

// A challan (goods moving without a sale, CGST Rule 55) or a numbered proforma. Neither uses a tax invoice number.
export async function issueOtherDocument(kind: OtherKind, input: { customer: Customer; company: Company; items: InvoiceLine[]; totals: InvoiceTotals; notes: string; issueDate: string }): Promise<OtherDoc> {
  const series = OTHER_SERIES[kind];
  if (cloudConfigured) {
    const doc = await issueDoc({
      kind, series, issueDate: input.issueDate, draftId: crypto.randomUUID(), customerName: input.customer.businessName, total: input.totals.total,
      body: { customer: input.customer, company: input.company, items: input.items, totals: input.totals, notes: input.notes },
    });
    return toOther((await query<any>(`SELECT * FROM local_other_docs WHERE number = ?`, [doc.number]))[0]);
  }
  const fy = financialYearOf(input.issueDate);
  const id = crypto.randomUUID();
  await execute(
    `INSERT INTO local_other_docs (id, kind, number, financial_year, seq, issue_date, customer_json, company_json, items_json, totals_json, total, notes, created_at)
     SELECT ?, ?, ? || '/' || ? || '/' || printf('%04d', coalesce(max(seq), 0) + 1), ?, coalesce(max(seq), 0) + 1, ?, ?, ?, ?, ?, ?, ?, ?
     FROM local_other_docs WHERE kind = ? AND financial_year = ? AND seq < 1000000`,
    [id, kind, series, fy, fy, input.issueDate, JSON.stringify(input.customer), JSON.stringify(input.company), JSON.stringify(input.items),
      JSON.stringify(input.totals), input.totals.total, input.notes, Date.now(), kind, fy],
  );
  return toOther((await query<any>(`SELECT * FROM local_other_docs WHERE id = ?`, [id]))[0]);
}

export async function cancelOtherDocument(doc: OtherDoc): Promise<void> {
  if (cloudConfigured) await cancelInCloud(doc.number);
  await execute(`UPDATE local_other_docs SET status = 'cancelled' WHERE id = ?`, [doc.id]);
}

// ---------- Cloud mirror ----------
// The local tables stay the read model (payments, notes, reports and GSTR-1 all join them); issued documents arrive from the cloud into them.

export async function getInvoice(id: string): Promise<Invoice> {
  const rows = await query<InvoiceRow>(`${INVOICE_SELECT} WHERE i.id = ?`, [id]);
  if (!rows[0]) throw new Error('That invoice is not on this computer yet. Wait a moment and try again.');
  return toInvoice(rows[0]);
}

// Copies cloud documents this computer does not have yet, and applies cancellations. Safe to repeat; says whether anything changed.
// A document whose number is already here (issued here, offline here, or uploaded from here) keeps its local id.
export async function mirrorDocuments(docs: CloudDoc[]): Promise<boolean> {
  const have = async (sql: string) => new Set((await query<{ n: string }>(sql)).map((r) => r.n));
  const [invoices, credits, debits, others, cancelledInvoices, cancelledOthers] = await Promise.all([
    have('SELECT invoice_number AS n FROM local_invoices'), have('SELECT credit_number AS n FROM local_credit_notes'), have('SELECT debit_number AS n FROM local_debit_notes'),
    have('SELECT number AS n FROM local_other_docs'), have(`SELECT invoice_number AS n FROM local_invoices WHERE status = 'cancelled'`), have(`SELECT number AS n FROM local_other_docs WHERE status = 'cancelled'`),
  ]);
  const ordered = (kind: CloudDoc['kind']) => docs.filter((d) => d.kind === kind).sort((a, b) => a.seq - b.seq);
  let changed = false;
  let firstError: unknown;
  const run = async (sql: string, params: unknown[]) => { try { await execute(sql, params); changed = true; } catch (e) { firstError ??= e; } };
  const at = (d: CloudDoc) => Date.parse(d.created_at) || Date.now();
  const seqOf = (d: CloudDoc) => localSeq(d.number, d.seq); // an offline serial is lifted so it never meets an online one in the unique (year, serial) index

  // Invoices go in as issued so notes can attach; cancellations are applied last
  for (const d of ordered('invoice').filter((d) => !invoices.has(d.number))) {
    const b = d.body;
    await run(
      `INSERT INTO local_invoices (id, invoice_number, financial_year, seq, issue_date, due_date, customer_id, customer_name,
         customer_json, company_json, items_json, totals_json, total, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [d.id, d.number, d.financial_year, seqOf(d), d.issue_date, b.dueDate, b.customer?.id ?? null, d.customer_name, JSON.stringify(b.customer),
        JSON.stringify(b.company), JSON.stringify(b.items), JSON.stringify(b.totals), d.total, b.notes ?? '', at(d)],
    );
  }
  for (const kind of ['debit_note', 'credit_note'] as const) {
    const [table, col, known] = kind === 'debit_note' ? ['local_debit_notes', 'debit_number', debits] as const : ['local_credit_notes', 'credit_number', credits] as const;
    for (const d of ordered(kind).filter((d) => !known.has(d.number))) {
      const b = d.body;
      await run(
        `INSERT INTO ${table} (id, ${col}, financial_year, seq, issue_date, invoice_id, items_json, totals_json, total, reason, created_at)
         SELECT ?, ?, ?, ?, ?, id, ?, ?, ?, ?, ? FROM local_invoices WHERE invoice_number = ?`,
        [d.id, d.number, d.financial_year, seqOf(d), d.issue_date, JSON.stringify(b.items), JSON.stringify(b.totals), d.total, b.reason ?? '', at(d), b.invoiceNumber],
      );
    }
  }
  for (const d of docs.filter((d) => (d.kind === 'challan' || d.kind === 'proforma') && !others.has(d.number)).sort((a, b) => a.seq - b.seq)) {
    const b = d.body;
    await run(
      `INSERT INTO local_other_docs (id, kind, number, financial_year, seq, issue_date, customer_json, company_json, items_json, totals_json, total, notes, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [d.id, d.kind, d.number, d.financial_year, seqOf(d), d.issue_date, JSON.stringify(b.customer), JSON.stringify(b.company), JSON.stringify(b.items),
        JSON.stringify(b.totals), d.total, b.notes ?? '', d.status, at(d)],
    );
  }
  for (const d of docs.filter((d) => (d.kind === 'challan' || d.kind === 'proforma') && d.status === 'cancelled' && !cancelledOthers.has(d.number))) {
    await run(`UPDATE local_other_docs SET status = 'cancelled' WHERE number = ?`, [d.number]);
  }
  for (const d of ordered('invoice').filter((d) => d.status === 'cancelled' && !cancelledInvoices.has(d.number))) {
    await run(`UPDATE local_invoices SET status = 'cancelled' WHERE invoice_number = ? AND status = 'issued'`, [d.number]);
  }
  if (firstError) throw firstError;
  return changed;
}

// Pulls what the backend changed since the last round (the cursor is kept in settings). True when something new arrived.
export async function syncDocuments(): Promise<boolean> {
  const { documents, cursor } = await listCloudDocuments((await getSetting<string>('pull:documents')) ?? EPOCH);
  const changed = await mirrorDocuments(documents);
  await setSetting('pull:documents', cursor);
  return changed;
}

// ---------- Offline billing ----------
// While the backend cannot be reached a counter keeps billing under its own series (S03/2026-27/0001), numbered by a counter kept in SQLite.
// Each such document is remembered in local_cloud_docs with everything the upload needs, and goes up in the background round once the backend answers.
// ponytail: if this computer's database is lost, the offline counter restarts at 1 and the backend refuses the clash; reseed it from /biller/series/S03/<year> then

const pendingChanged = () => (globalThis as any).window?.dispatchEvent?.(new Event('pending-uploads')); // the sidebar and settings recount

interface IssueSpec {
  kind: DocKind; series: string; issueDate: string; draftId: string; invoiceId?: string | null; invoiceNumber?: string;
  customerName: string; total: number; body: object;
  offline?: boolean; // skip the backend: a note against an invoice that has not been uploaded yet
}

// Issues in the cloud and mirrors the document locally. If the backend cannot answer (no network, or 5xx), issues under this counter's offline series instead.
// A refusal (4xx) is not an outage and is passed on.
async function issueDoc(spec: IssueSpec): Promise<CloudDoc> {
  if (!spec.offline) {
    try {
      const doc = await issueCloudDocument({ ...spec, invoiceId: spec.invoiceId ?? null });
      await mirrorDocuments([doc]);
      return doc;
    } catch (e) {
      if (!isOutage(e)) throw e;
      return issueOffline(spec, e);
    }
  }
  return issueOffline(spec);
}

// The terminal this computer last heard from the backend, kept so offline billing works right after a restart with no network
async function savedTerminal(cause?: unknown): Promise<Terminal> {
  const t = await getSetting<Terminal>('cloudTerminal');
  if (t?.status === 'approved') return t;
  throw cause ?? new Error('Cloud billing: The billing server cannot be reached, and this computer has not been approved yet.');
}

async function nextOfflineSerial(kind: DocKind, fy: string, cause?: unknown): Promise<{ series: string; seq: number }> {
  const series = offlineSeriesFor(kind, (await savedTerminal(cause)).number);
  const [row] = await query<{ last_seq: number }>('SELECT last_seq FROM local_offline_seq WHERE series = ? AND financial_year = ?', [series, fy]);
  return { series, seq: (row?.last_seq ?? 0) + 1 };
}

async function nextOfflineNumber(kind: DocKind, fy: string, cause: unknown): Promise<string> {
  const { series, seq } = await nextOfflineSerial(kind, fy, cause);
  return formatNumber(series, fy, seq);
}

async function issueOffline(spec: IssueSpec, cause?: unknown): Promise<CloudDoc> {
  const fy = financialYearOf(spec.issueDate);
  const { series, seq } = await nextOfflineSerial(spec.kind, fy, cause);
  const number = formatNumber(series, fy, seq);
  const doc: CloudDoc = {
    id: spec.draftId, kind: spec.kind, number, series, financial_year: fy, seq, issue_date: spec.issueDate, invoice_id: null,
    customer_name: spec.customerName, total: spec.total, status: 'issued', body: spec.body, created_at: new Date().toISOString(),
  };
  const payload = { kind: spec.kind, number, issueDate: spec.issueDate, draftId: spec.draftId, invoiceNumber: spec.invoiceNumber ?? null, customerName: spec.customerName, total: spec.total, body: spec.body };
  await batch([
    { sql: `INSERT INTO local_offline_seq (series, financial_year, last_seq) VALUES (?, ?, ?) ON CONFLICT(series, financial_year) DO UPDATE SET last_seq = excluded.last_seq`, params: [series, fy, seq] },
    { sql: `INSERT INTO local_cloud_docs (number, kind, draft_id, payload) VALUES (?, ?, ?, ?)`, params: [number, spec.kind, spec.draftId, JSON.stringify(payload)] },
  ]);
  try {
    await mirrorDocuments([doc]);
  } catch (e) {
    await batch([
      { sql: `DELETE FROM local_cloud_docs WHERE number = ?`, params: [number] },
      { sql: `UPDATE local_offline_seq SET last_seq = ? WHERE series = ? AND financial_year = ?`, params: [seq - 1, series, fy] },
    ]);
    throw e;
  }
  pendingChanged();
  return doc;
}

export async function countPendingUploads(): Promise<number> {
  return (await query<{ n: number }>('SELECT count(*) AS n FROM local_cloud_docs WHERE pending = 1'))[0]?.n ?? 0;
}

const isPending = async (number: string) => (await query('SELECT 1 AS x FROM local_cloud_docs WHERE number = ? AND pending = 1', [number])).length > 0;

// The backend's id for a document: remembered for bills uploaded from here, otherwise the document came from the backend and kept its id
async function cloudIdOf(number: string): Promise<string> {
  const [known] = await query<{ cloud_id: string | null }>('SELECT cloud_id FROM local_cloud_docs WHERE number = ?', [number]);
  if (known?.cloud_id) return known.cloud_id;
  for (const [table, col] of [['local_invoices', 'invoice_number'], ['local_credit_notes', 'credit_number'], ['local_debit_notes', 'debit_number'], ['local_other_docs', 'number']]) {
    const [r] = await query<{ id: string }>(`SELECT id FROM ${table} WHERE ${col} = ?`, [number]);
    if (r) return r.id;
  }
  throw new Error(`Cloud billing: ${number} is not in the cloud yet. Run "Upload old bills" in Settings > Cloud Billing first.`);
}

// A bill still waiting to upload is cancelled here only; it goes up as cancelled
async function cancelInCloud(number: string): Promise<void> {
  if (await isPending(number)) return;
  try {
    await cancelCloudDocument(await cloudIdOf(number));
  } catch (e) {
    if (e instanceof CloudError && e.status === 404) throw new Error(`Cloud billing: ${number} is not in the cloud yet. Run "Upload old bills" in Settings > Cloud Billing first.`);
    throw e;
  }
}

async function localStatus(kind: DocKind, number: string): Promise<'issued' | 'cancelled'> {
  const table = kind === 'invoice' ? ['local_invoices', 'invoice_number'] : kind === 'challan' || kind === 'proforma' ? ['local_other_docs', 'number'] : null;
  if (!table) return 'issued'; // notes cannot be cancelled
  const [r] = await query<{ status: string }>(`SELECT status FROM ${table[0]} WHERE ${table[1]} = ?`, [number]);
  return r?.status === 'cancelled' ? 'cancelled' : 'issued';
}

// Sends offline bills to the backend, invoices before their notes. Stops quietly when the backend is unreachable; a bill it refuses is reported
// after the rest have gone. True when something went up.
export async function uploadPendingDocuments(): Promise<boolean> {
  if (!cloudConfigured) return false;
  const rows = await query<{ number: string; kind: DocKind; draft_id: string; payload: string }>(
    `SELECT number, kind, draft_id, payload FROM local_cloud_docs WHERE pending = 1 ORDER BY (kind <> 'invoice'), rowid`);
  let sent = false;
  let firstError: unknown;
  for (const r of rows) {
    const p = JSON.parse(r.payload);
    try {
      const doc = await importCloudDocument({ ...p, invoiceId: null, status: await localStatus(r.kind, r.number) });
      await execute('UPDATE local_cloud_docs SET pending = 0, cloud_id = ? WHERE number = ?', [doc.id, r.number]);
      if (r.kind === 'invoice') tombstoneDraft(r.draft_id).catch(() => undefined); // the draft was deleted while the backend was away
      sent = true;
    } catch (e) {
      firstError ??= e;
      if (isOutage(e)) break;
    }
  }
  if (sent) pendingChanged();
  if (firstError) throw firstError;
  return sent;
}

// One-time upload of bills issued before the cloud was connected. Keeps their numbers; running it again skips what is already up.
export async function uploadLegacyDocuments(): Promise<number> {
  const inCloud = new Map((await listCloudDocuments()).documents.map((d) => [d.number, d.id])); // bills the backend already has (numbered there, or uploaded before)
  const remember = (number: string, kind: DocKind, draftId: string, cloudId: string) => execute(
    `INSERT INTO local_cloud_docs (number, kind, draft_id, payload, cloud_id, pending) VALUES (?, ?, ?, '', ?, 0) ON CONFLICT(number) DO UPDATE SET cloud_id = excluded.cloud_id`,
    [number, kind, draftId, cloudId]);
  const invoices = (await query<InvoiceRow>(`SELECT i.*, 0 AS paid, 0 AS credited, 0 AS debited FROM local_invoices i ORDER BY i.financial_year, i.seq`)).map(toInvoice);
  const cloudIds = new Map<string, string>(); // local invoice id -> cloud id
  let uploaded = 0;
  for (const inv of invoices) {
    let id = inCloud.get(inv.invoiceNumber);
    if (!id) {
      id = (await importCloudDocument({
        kind: 'invoice', number: inv.invoiceNumber, issueDate: inv.issueDate, draftId: inv.id, invoiceId: null, customerName: inv.customer.businessName,
        total: inv.total, status: inv.status,
        body: { customer: inv.customer, company: inv.company, items: inv.items, totals: inv.totals, notes: inv.notes, dueDate: inv.dueDate },
      })).id;
      uploaded++;
    }
    if (id !== inv.id) await remember(inv.invoiceNumber, 'invoice', inv.id, id);
    cloudIds.set(inv.id, id);
  }
  const notes = [
    ...(await listDebitNotes()).map((n) => ({ kind: 'debit_note' as const, number: n.debitNumber, n })),
    ...(await listCreditNotes()).map((n) => ({ kind: 'credit_note' as const, number: n.creditNumber, n })),
  ];
  for (const { kind, number, n } of notes) {
    let id = inCloud.get(number);
    if (!id) {
      id = (await importCloudDocument({
        kind, number, issueDate: n.issueDate, draftId: n.id, invoiceId: cloudIds.get(n.invoiceId) ?? null, customerName: n.customer.businessName,
        total: n.total, status: 'issued', body: { invoiceNumber: n.invoiceNumber, items: n.items, totals: n.totals, reason: n.reason },
      })).id;
      uploaded++;
    }
    if (id !== n.id) await remember(number, kind, n.id, id);
  }
  await syncDocuments();
  return uploaded;
}

// ---------- Credit and debit notes ----------

// A note gets the next number of its own series (CN or DN) for its financial year.
// ponytail: only the total is capped (by trigger); returned quantity per line across several notes is not tracked
async function issueNote(table: 'local_credit_notes' | 'local_debit_notes', prefix: 'CN' | 'DN', input: { invoiceId: string; items: InvoiceLine[]; totals: InvoiceTotals; reason: string; issueDate: string }): Promise<void> {
  if (cloudConfigured) {
    const inv = await getInvoice(input.invoiceId);
    if (inv.status !== 'issued') throw new Error('Debit and credit notes can only be issued against an issued invoice.');
    // The cloud has no cap of its own, so check it here, before a number is used
    if (prefix === 'CN' && input.totals.total > inv.total + inv.debited - inv.credited + 0.005) throw new Error('Credit is more than the invoice value.');
    // An invoice still waiting to upload has no backend id yet, so its note is numbered offline too and names the invoice by number
    const offline = await isPending(inv.invoiceNumber);
    await issueDoc({
      kind: prefix === 'CN' ? 'credit_note' : 'debit_note', series: prefix, issueDate: input.issueDate, draftId: crypto.randomUUID(),
      invoiceId: offline ? null : await cloudIdOf(inv.invoiceNumber), invoiceNumber: inv.invoiceNumber, offline, customerName: inv.customer.businessName, total: input.totals.total,
      body: { invoiceNumber: inv.invoiceNumber, items: input.items, totals: input.totals, reason: input.reason },
    });
    return;
  }
  const fy = financialYearOf(input.issueDate);
  const numberColumn = table === 'local_credit_notes' ? 'credit_number' : 'debit_number';
  return execute(
    `INSERT INTO ${table} (id, ${numberColumn}, financial_year, seq, issue_date, invoice_id, items_json, totals_json, total, reason, created_at)
     SELECT ?, ? || '/' || ? || '/' || printf('%04d', coalesce(max(seq), 0) + 1), ?, coalesce(max(seq), 0) + 1, ?, ?, ?, ?, ?, ?, ?
     FROM ${table} WHERE financial_year = ? AND seq < 1000000`,
    [crypto.randomUUID(), prefix, fy, fy, input.issueDate, input.invoiceId, JSON.stringify(input.items), JSON.stringify(input.totals),
      input.totals.total, input.reason, Date.now(), fy],
  );
}

export const issueCreditNote = (input: Parameters<typeof issueNote>[2]) => issueNote('local_credit_notes', 'CN', input);
export const issueDebitNote = (input: Parameters<typeof issueNote>[2]) => issueNote('local_debit_notes', 'DN', input);

async function listNotes(table: 'local_credit_notes' | 'local_debit_notes', range?: { from: string; to: string }) {
  const rows = await query<any>(
    `SELECT n.*, i.invoice_number, i.issue_date AS invoice_date, i.total AS invoice_total, i.customer_json, i.company_json
     FROM ${table} n JOIN local_invoices i ON i.id = n.invoice_id
     ${range ? 'WHERE n.issue_date BETWEEN ? AND ?' : ''} ORDER BY n.financial_year DESC, n.seq DESC`,
    range ? [range.from, range.to] : [],
  );
  return rows.map((r): Note & { number: string } => ({
    id: r.id, number: r.credit_number ?? r.debit_number, issueDate: r.issue_date, invoiceId: r.invoice_id, invoiceNumber: r.invoice_number,
    invoiceDate: r.invoice_date, invoiceTotal: r.invoice_total, customer: JSON.parse(r.customer_json), company: JSON.parse(r.company_json),
    items: JSON.parse(r.items_json), totals: JSON.parse(r.totals_json), total: r.total, reason: r.reason,
  }));
}

export const listCreditNotes = async (range?: { from: string; to: string }): Promise<CreditNote[]> =>
  (await listNotes('local_credit_notes', range)).map(({ number, ...n }) => ({ ...n, creditNumber: number }));
export const listDebitNotes = async (range?: { from: string; to: string }): Promise<DebitNote[]> =>
  (await listNotes('local_debit_notes', range)).map(({ number, ...n }) => ({ ...n, debitNumber: number }));

// ---------- Audit log (written by database triggers) ----------

export interface AuditEntry {
  id: number;
  at: number;
  entity: string;
  entityId: string;
  action: 'create' | 'update' | 'delete';
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

// Newest first. `from`/`to` are local dates (YYYY-MM-DD), inclusive.
export async function listAudit(range: { from: string; to: string }, limit = 1000): Promise<AuditEntry[]> {
  const start = new Date(`${range.from}T00:00:00`).getTime();
  const end = new Date(`${range.to}T23:59:59.999`).getTime();
  const rows = await query<any>('SELECT * FROM local_audit WHERE at BETWEEN ? AND ? ORDER BY id DESC LIMIT ?', [start, end, limit]);
  return rows.map((r) => ({
    id: r.id, at: r.at, entity: r.entity, entityId: r.entity_id, action: r.action,
    before: r.before_json ? JSON.parse(r.before_json) : null, after: r.after_json ? JSON.parse(r.after_json) : null,
  }));
}

// ---------- Payments ----------

// Overpayment and payments against cancelled invoices are rejected by a database trigger
export function addPayment(p: { invoiceId: string; amount: number; paidOn: string; method: string; reference: string }): Promise<void> {
  return execute(
    `INSERT INTO local_payments (id, invoice_id, amount, paid_on, method, reference, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [crypto.randomUUID(), p.invoiceId, p.amount, p.paidOn, p.method, p.reference, Date.now()],
  );
}

export function listPayments(): Promise<Payment[]> {
  return query<Payment>(
    `SELECT p.id, p.invoice_id AS invoiceId, i.invoice_number AS invoiceNumber, i.customer_name AS customerName,
       p.amount, p.paid_on AS paidOn, p.method, coalesce(p.reference, '') AS reference
     FROM local_payments p JOIN local_invoices i ON i.id = p.invoice_id
     WHERE i.deleted_at IS NULL
     ORDER BY p.paid_on DESC, p.created_at DESC`,
  );
}

export function listPaymentsForInvoice(invoiceId: string): Promise<Payment[]> {
  return query<Payment>(
    `SELECT p.id, p.invoice_id AS invoiceId, i.invoice_number AS invoiceNumber, i.customer_name AS customerName,
       p.amount, p.paid_on AS paidOn, p.method, coalesce(p.reference, '') AS reference
     FROM local_payments p JOIN local_invoices i ON i.id = p.invoice_id
     WHERE p.invoice_id = ?
     ORDER BY p.paid_on ASC, p.created_at ASC`,
    [invoiceId],
  );
}

// ---------- Settings ----------

export async function getSetting<T>(key: string): Promise<T | null> {
  const rows = await query<{ value: string }>(`SELECT value FROM local_settings WHERE key = ?`, [key]);
  return rows[0] ? JSON.parse(rows[0].value) : null;
}

export function setSetting(key: string, value: unknown): Promise<void> {
  return execute(
    `INSERT INTO local_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, JSON.stringify(value)],
  );
}

// ---------- First-run checklist ----------

export async function getSetupCounts(): Promise<{ products: number; customers: number; invoices: number }> {
  const [row] = await query<{ products: number; customers: number; invoices: number }>(
    `SELECT (SELECT count(*) FROM local_products) AS products, (SELECT count(*) FROM local_customers) AS customers, (SELECT count(*) FROM local_invoices) AS invoices`);
  return row;
}

// ---------- Derived values ----------

export const outstandingOf = (inv: Invoice) =>
  inv.status === 'cancelled' ? 0 : Math.max(0, Math.round((inv.total + inv.debited - inv.paid - inv.credited) * 100) / 100);

// Whole days past the due date for an invoice that still has money outstanding; 0 when not overdue
export const daysOverdue = (inv: Invoice) =>
  outstandingOf(inv) < 0.01 ? 0 : Math.max(0, Math.floor((Date.parse(new Date().toLocaleDateString('en-CA')) - Date.parse(inv.dueDate)) / 86_400_000));

export function paymentStatusOf(inv: Invoice): { label: string; badge: string } {
  if (inv.status === 'cancelled') return { label: 'Cancelled', badge: 'badge badge-danger' };
  if (inv.credited >= inv.total + inv.debited - 0.005) return { label: 'Credited', badge: 'badge badge-accent' };
  if (outstandingOf(inv) < 0.01) return { label: 'Paid', badge: 'badge badge-success' };
  // Green paid, amber waiting, red past the due date
  const overdue = inv.dueDate < new Date().toLocaleDateString('en-CA');
  if (inv.paid > 0) return { label: 'Partly Paid', badge: overdue ? 'badge badge-danger' : 'badge badge-warn' };
  return overdue ? { label: 'Overdue', badge: 'badge badge-danger' } : { label: 'Unpaid', badge: 'badge badge-warn' };
}

// For src/lib/sync.ts
export { query as dbQuery, execute as dbExecute };
