// Shares customers, products, payments, quotations/parked bills and the company profile between billing computers (0002_shared_entities.sql).
// Each table is pulled (rows the cloud changed since last time), then pushed (rows changed here since last time).
// Customers, products, drafts and the profile are last-writer-wins on updated_ms; the cloud ignores older or equal writes, so nothing echoes back.
import { dbQuery, dbExecute, getSetting, setSetting } from './db.ts';
import { cloudFrom, cloudConfigured } from './supabase.ts';
import { useSystemStore } from '../store/useSystemStore';

const PAGE = 1000;
type Row = Record<string, any>;

// Postgres error codes that mean "this row can never go up" (duplicate SKU/GSTIN, payment over the balance) versus "try again later"
const PERMANENT = new Set(['23505', 'P0001', '23514']);

async function pulled(table: string, apply: (row: Row) => Promise<boolean>): Promise<boolean> {
  const key = `pull:${table}`;
  let cursor = (await getSetting<string>(key)) ?? '1970-01-01T00:00:00Z';
  let changed = false;
  for (;;) {
    const { data, error } = await cloudFrom(table).select('*').gte('synced_at', cursor).order('synced_at').limit(PAGE);
    if (error) throw new Error(`Cloud billing: ${error.message}`);
    for (const row of data ?? []) if (await apply(row)) changed = true;
    if (!data?.length) break;
    const last = data[data.length - 1].synced_at;
    const more = data.length === PAGE && last !== cursor; // gte re-reads the last instant next time; applying is idempotent
    cursor = last;
    if (!more) break;
  }
  await setSetting(key, cursor);
  return changed;
}

// Sends rows changed here since the last push. Rows the cloud refuses for good (duplicate SKU, payment over the balance) are skipped and reported.
async function pushed(table: string, localRows: Row[], tsOf: (r: Row) => number, toCloud: (r: Row) => Row, upsert: Record<string, unknown> = { onConflict: 'id' }): Promise<string[]> {
  const key = `push:${table}`;
  const skipped: string[] = [];
  let done = (await getSetting<number>(key)) ?? 0;
  let blocked = false; // a transient failure: the cursor must not pass this row
  for (const r of localRows) {
    const { error } = await cloudFrom(table).upsert(toCloud(r), upsert);
    if (error) {
      if (!PERMANENT.has(error.code)) { blocked = true; skipped.push(error.message); continue; }
      skipped.push(error.message);
    }
    if (!blocked) done = Math.max(done, tsOf(r));
  }
  await setSetting(key, done);
  return skipped;
}

const since = async (table: string) => (await getSetting<number>(`push:${table}`)) ?? 0;
const json = (s: string | null) => (s ? JSON.parse(s) : null);

// ---------- Customers ----------
const pullCustomers = () => pulled('customers', async (c) => {
  const [have] = await dbQuery<{ updated_at: number }>('SELECT updated_at FROM local_customers WHERE id = ?', [c.id]);
  if (have && have.updated_at >= c.updated_ms) return false;
  await dbExecute(
    `INSERT INTO local_customers (id, business_name, contact_person, gstin, email, phone, billing_address, state_name, state_code, pincode, payment_terms_days, is_active, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET business_name=excluded.business_name, contact_person=excluded.contact_person, gstin=excluded.gstin, email=excluded.email,
       phone=excluded.phone, billing_address=excluded.billing_address, state_name=excluded.state_name, state_code=excluded.state_code, pincode=excluded.pincode,
       payment_terms_days=excluded.payment_terms_days, is_active=excluded.is_active, updated_at=excluded.updated_at`,
    [c.id, c.business_name, c.contact_person, c.gstin || null, c.email, c.phone, c.billing_address, c.state_name, c.state_code, c.pincode, c.payment_terms_days, c.is_active ? 1 : 0, c.updated_ms]);
  return true;
});
const pushCustomers = async () => pushed('customers',
  await dbQuery('SELECT * FROM local_customers WHERE updated_at > ? ORDER BY updated_at', [await since('customers')]),
  (r) => r.updated_at,
  (r) => ({ id: r.id, business_name: r.business_name, contact_person: r.contact_person, gstin: r.gstin || null, email: r.email, phone: r.phone, billing_address: r.billing_address,
    state_name: r.state_name, state_code: r.state_code, pincode: r.pincode, payment_terms_days: r.payment_terms_days, is_active: !!r.is_active, updated_ms: r.updated_at }));

// ---------- Products ----------
const pullProducts = () => pulled('products', async (p) => {
  // The SKU is the real identity: a product made on two computers is one row here, and takes the cloud's id
  const [have] = await dbQuery<{ id: string; updated_at: number }>('SELECT id, updated_at FROM local_products WHERE id = ? OR sku = ?', [p.id, p.sku]);
  if (have && have.updated_at >= p.updated_ms && have.id === p.id) return false;
  if (have && have.updated_at >= p.updated_ms) { await dbExecute('UPDATE local_products SET id = ? WHERE id = ?', [p.id, have.id]); return false; }
  const values = [p.id, p.sku, p.name, p.brand, p.description, p.unit, p.hsn_code, p.gst_rate, p.default_price, p.search_aliases, p.stock_qty, p.is_active ? 1 : 0, p.updated_ms];
  if (have) {
    await dbExecute(`UPDATE local_products SET id=?, sku=?, name=?, brand=?, description=?, unit=?, hsn_code=?, gst_rate=?, default_price=?, search_aliases=?, stock_qty=?, is_active=?, updated_at=? WHERE id = ?`, [...values, have.id]);
  } else {
    await dbExecute(`INSERT INTO local_products (id, sku, name, brand, description, unit, hsn_code, gst_rate, default_price, search_aliases, stock_qty, is_active, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, values);
  }
  return true;
});
const pushProducts = async () => pushed('products',
  await dbQuery('SELECT * FROM local_products WHERE updated_at > ? ORDER BY updated_at', [await since('products')]),
  (r) => r.updated_at,
  (r) => ({ id: r.id, sku: r.sku, name: r.name, brand: r.brand, description: r.description, unit: r.unit, hsn_code: r.hsn_code, gst_rate: r.gst_rate, default_price: r.default_price,
    search_aliases: r.search_aliases, stock_qty: r.stock_qty, is_active: !!r.is_active, updated_ms: r.updated_at }));

// ---------- Payments ----------
const pullPayments = () => pulled('payments', async (p) => {
  const [had] = await dbQuery('SELECT 1 AS x FROM local_payments WHERE id = ?', [p.id]);
  if (had) return false;
  if (!(await dbQuery('SELECT 1 AS x FROM local_invoices WHERE invoice_number = ?', [p.invoice_number])).length) {
    throw new Error(`Cloud billing: payment for ${p.invoice_number} is waiting for that invoice to arrive.`); // holds the cursor, so it is read again next round
  }
  try {
    await dbExecute(
      `INSERT INTO local_payments (id, invoice_id, amount, paid_on, method, reference, created_at)
       SELECT ?, id, ?, ?, ?, ?, ? FROM local_invoices WHERE invoice_number = ?`,
      [p.id, p.amount, p.paid_on, p.method, p.reference, p.created_ms, p.invoice_number]);
  } catch { return false; } // the local balance rule refuses it (already fully paid here); skip
  return true;
});
const pushPayments = async () => pushed('payments',
  await dbQuery(`SELECT p.*, i.invoice_number FROM local_payments p JOIN local_invoices i ON i.id = p.invoice_id WHERE p.created_at > ? ORDER BY p.created_at`, [await since('payments')]),
  (r) => r.created_at,
  (r) => ({ id: r.id, invoice_number: r.invoice_number, amount: r.amount, paid_on: r.paid_on, method: r.method, reference: r.reference, created_ms: r.created_at }),
  { onConflict: 'id', ignoreDuplicates: true });

// ---------- Drafts (quotations and parked bills) ----------
const pullDrafts = () => pulled('drafts', async (d) => {
  const [have] = await dbQuery<{ updated_at: number }>('SELECT updated_at FROM local_drafts WHERE draft_id = ?', [d.draft_id]);
  if (have && have.updated_at >= d.updated_ms) return false;
  if (d.deleted || (d.kind === 'invoice' && !d.is_parked)) {
    // Deleted, issued, or taken back into someone's active draft: no longer shared
    if (have) await dbExecute('DELETE FROM local_drafts WHERE draft_id = ?', [d.draft_id]);
    return !!have;
  }
  await dbExecute(
    `INSERT INTO local_drafts (draft_id, kind, is_parked, customer_json, items_json, totals_json, notes, valid_until, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(draft_id) DO UPDATE SET kind=excluded.kind, is_parked=excluded.is_parked, customer_json=excluded.customer_json, items_json=excluded.items_json,
       totals_json=excluded.totals_json, notes=excluded.notes, valid_until=excluded.valid_until, status=excluded.status, updated_at=excluded.updated_at`,
    [d.draft_id, d.kind, d.is_parked ? 1 : 0, d.customer_json ? JSON.stringify(d.customer_json) : null, JSON.stringify(d.items_json), JSON.stringify(d.totals_json),
      d.notes, d.valid_until, d.status, d.updated_ms, d.updated_ms]);
  return true;
});
const pushDrafts = async () => pushed('drafts',
  await dbQuery('SELECT * FROM local_drafts WHERE updated_at > ? ORDER BY updated_at', [await since('drafts')]),
  (r) => r.updated_at,
  (r) => ({ draft_id: r.draft_id, kind: r.kind, is_parked: !!r.is_parked, status: r.status, customer_json: json(r.customer_json), items_json: json(r.items_json), totals_json: json(r.totals_json),
    notes: r.notes, valid_until: r.valid_until, deleted: false, updated_ms: r.updated_at }),
  { onConflict: 'draft_id' });

// ---------- Company profile ----------
async function syncCompany(): Promise<boolean> {
  let changed = false;
  const { data, error } = await cloudFrom('company_profile').select('*').eq('id', 1).maybeSingle();
  if (error) throw new Error(`Cloud billing: ${error.message}`);
  const localAt = (await getSetting<number>('companyAt')) ?? 0;
  if (data && data.updated_ms > localAt) {
    await setSetting('company', data.body);
    await setSetting('companyAt', data.updated_ms);
    await useSystemStore.getState().loadCompany();
    changed = true;
  } else if ((await getSetting('company')) && localAt > (data?.updated_ms ?? 0)) {
    const { error: pushError } = await cloudFrom('company_profile').upsert({ id: 1, body: await getSetting('company'), updated_ms: localAt || 1 }, { onConflict: 'id' });
    if (pushError) throw new Error(`Cloud billing: ${pushError.message}`);
  }
  return changed;
}

let running = false;
// One full round. Returns true when something arrived from another computer (so lists should reload). Throws the first problem after trying everything.
export async function syncEntities(): Promise<boolean> {
  if (!cloudConfigured || running) return false;
  running = true;
  let changed = false;
  let firstError: unknown;
  const step = async (job: () => Promise<boolean | string[] | void>) => {
    try {
      const r = await job();
      if (r === true) changed = true;
      if (Array.isArray(r) && r.length) throw new Error(`Cloud billing: ${r[0]}${r.length > 1 ? ` (and ${r.length - 1} more)` : ''}`);
    } catch (e) { firstError ??= e; }
  };
  try {
    // Pull before push, so a stale local row never beats a newer cloud one
    await step(pullCustomers); await step(pullProducts); await step(pullPayments); await step(pullDrafts); await step(syncCompany);
    await step(pushCustomers); await step(pushProducts); await step(pushPayments); await step(pushDrafts);
  } finally {
    running = false;
  }
  if (firstError) throw firstError;
  return changed;
}
