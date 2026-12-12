// Skyrostore (Medusa 2) online orders, shown as GST invoices in the SKYW series. Read through the backend's /biller/store/* routes with this
// computer's terminal token: no store address or key is kept here. Skyrostore keeps amounts in paise and its prices include GST (see storeRate in gst.ts).
// Seller details come from the current Company profile.
import { computeInvoice, rupeesFromPaise, storeRate, type InvoiceLine } from './gst';
import type { Customer, Invoice, Product } from './db';
import { cloudCall, cloudConfigured } from './cloud';
import { INDIAN_STATES } from './utils';
import type { PrintableDocument } from './pdf';
import type { Company } from '../store/useSystemStore';

export interface StoreOrder {
  id: string;
  display_id: number;
  created_at: string;
  status: string;
  email?: string;
  payment_status?: string;
  fulfillment_status?: string;
  total: number;
  items: { title: string; quantity: number; unit_price: number; is_tax_inclusive?: boolean; tax_lines?: { rate: number }[]; variant?: { sku?: string; product?: { metadata?: Record<string, any> } } }[];
  shipping_address?: { first_name?: string; last_name?: string; company?: string; phone?: string; address_1?: string; address_2?: string; city?: string; province?: string; postal_code?: string };
  payment_collections?: { payments?: { data?: Record<string, any> }[] }[];
  metadata?: Record<string, any>;
}

// Latest 100 orders, or those matching a search (order number, email, phone, name or payment id)
export async function fetchStoreOrders(search: string): Promise<StoreOrder[]> {
  const q = search.replace(/^#/, '').trim();
  return (await cloudCall<{ orders?: StoreOrder[] }>(`/biller/store/orders${q ? `?q=${encodeURIComponent(q)}` : ''}`)).orders ?? [];
}

// Orders created between two dates (YYYY-MM-DD, inclusive, Indian time)
export async function fetchStoreOrdersBetween(from: string, to: string): Promise<StoreOrder[]> {
  return (await cloudCall<{ orders?: StoreOrder[] }>(`/biller/store/orders?from=${from}&to=${to}`)).orders ?? [];
}

// The store's orders as invoices, so GSTR-1 can count them with the counter bills. A cancelled order stays in the document summary only.
export function ordersAsInvoices(orders: StoreOrder[], company: Company): Invoice[] {
  return orders.map((o) => {
    const d = orderDocument(o, company);
    return {
      id: o.id, invoiceNumber: d.number, financialYear: '', issueDate: d.date, dueDate: d.date, customer: d.customer, company, items: d.items,
      totals: d.totals, total: d.totals.total, notes: d.notes, status: o.status === 'canceled' ? 'cancelled' : 'issued', paid: d.paid ?? 0, credited: 0, debited: 0,
    } as Invoice;
  });
}

// Catalogue pull: one row per variant with a SKU; HSN, GST rate and brand come from the store's product data. Prices are paise.
export async function fetchStoreProducts(): Promise<(Omit<Product, 'id'> & { stockQty: number | null })[]> {
  const { products = [] } = await cloudCall<{ products: { sku: string; name: string; brand?: string; hsn_code?: string; gst_rate?: number; price_paise?: number; stock_qty: number | null }[] }>('/biller/store/products');
  return products.map((p) => ({
    sku: String(p.sku).toUpperCase(), name: p.name, brand: p.brand ?? '', description: '', unit: 'NOS', hsnCode: p.hsn_code ?? '', gstRate: Number(p.gst_rate ?? 18),
    defaultPrice: rupeesFromPaise(Number(p.price_paise ?? 0)), searchAliases: '', stockQty: typeof p.stock_qty === 'number' ? p.stock_qty : null,
  }));
}

// Counter sale (direction -1) or cancelled counter sale (+1): moves the website stock. `reference` is the invoice number,
// so the store can ignore a repeat. Served by POST /biller/store/adjust-stock on the backend. Does nothing when this computer has no cloud login.
export async function syncStock(items: InvoiceLine[], direction: 1 | -1, reference: string): Promise<void> {
  if (!cloudConfigured) return;
  const adjustments = items.filter((l) => l.sku && !l.freight).map((l) => ({ sku: l.sku, quantity: direction * l.qty }));
  if (adjustments.length === 0) return;
  // One reference per action: a sale and its later cancellation of the same invoice must not look like a repeat of each other
  const res = await cloudCall<{ results?: { sku: string; status: string; short?: number }[] }>('/biller/store/adjust-stock', 'POST', { reference: `${reference}:${direction === -1 ? 'sale' : 'restock'}`, adjustments });
  const problems = (res.results ?? []).filter((r) => r.status !== 'applied');
  if (problems.length) throw new Error(`Not fully matched in the store: ${problems.map((r) => `${r.sku} (${r.status === 'short' ? `${r.short} short` : r.status.replace('_', ' ')})`).join(', ')}.`);
}

// Razorpay ids live in the payment's provider data; "pay_..." is what the bank statement shows
export const paymentIdOf = (o: StoreOrder): string | undefined =>
  o.payment_collections?.flatMap((c) => c.payments ?? []).map((p) => p.data?.id ?? p.data?.razorpay_payment_id).find((v) => typeof v === 'string' && v.startsWith('pay_'));

const financialYear = (iso: string) => {
  const d = new Date(iso);
  const y = d.getFullYear() - (d.getMonth() < 3 ? 1 : 0);
  return `${String(y % 100).padStart(2, '0')}-${String((y + 1) % 100).padStart(2, '0')}`;
};
// The store's order number is already unique and consecutive, so it doubles as the invoice serial (CGST Rule 46(b): separate series per channel).
// Short year (26-27) keeps it within GST's 16 characters: SKYW/26-27/0005
export const storeInvoiceNumber = (o: StoreOrder) => `SKYW/${financialYear(o.created_at)}/${String(o.display_id).padStart(4, '0')}`;

const stateCodeOf = (name = '') => Object.entries(INDIAN_STATES).find(([, n]) => n.toLowerCase() === name.trim().toLowerCase())?.[0];

export function orderDocument(o: StoreOrder, company: Company): PrintableDocument {
  const a = o.shipping_address ?? {};
  const stateCode = stateCodeOf(a.province) ?? company.stateCode;
  const person = [a.first_name, a.last_name].filter(Boolean).join(' ');
  const customer: Customer = {
    id: o.id,
    businessName: a.company || person || o.email || 'Online customer',
    contactPerson: person,
    gstin: String(o.metadata?.gstin ?? ''),
    email: o.email ?? '',
    phone: a.phone ?? '',
    billingAddress: [a.address_1, a.address_2, a.city, a.province, a.postal_code].filter(Boolean).join(', '),
    stateCode,
    stateName: INDIAN_STATES[stateCode] ?? '',
    pincode: a.postal_code ?? '',
    paymentTermsDays: 0,
  };
  const items: InvoiceLine[] = o.items.map((i) => {
    const metaRate = Number(i.variant?.product?.metadata?.gst_rate);
    const gstRate = i.tax_lines?.[0]?.rate ?? (Number.isFinite(metaRate) && metaRate > 0 ? metaRate : 18);
    return {
      sku: i.variant?.sku ?? '',
      description: i.title,
      hsnCode: String(i.variant?.product?.metadata?.hsn ?? i.variant?.product?.metadata?.hsn_code ?? ''),
      unit: 'NOS',
      qty: i.quantity,
      rate: storeRate(i.unit_price, gstRate),
      discountPct: 0,
      gstRate,
    };
  });
  const totals = computeInvoice(items, company.stateCode, stateCode);
  const payId = paymentIdOf(o);
  const paid = o.payment_status === 'captured' || o.payment_status === 'paid' ? totals.total : 0;
  const day = o.created_at.slice(0, 10);
  return {
    title: 'Tax Invoice',
    number: storeInvoiceNumber(o),
    date: day,
    secondDateLabel: 'Due Date',
    secondDate: day,
    reference: `Online order #${o.display_id}`,
    company,
    customer,
    items,
    totals,
    notes: payId ? `Paid online via Razorpay. Transaction ID: ${payId}` : '',
    paid,
    balanceDue: totals.total - paid,
    payments: payId && paid > 0 ? [{
      id: o.id,
      invoiceId: o.id,
      invoiceNumber: storeInvoiceNumber(o),
      customerName: customer.businessName,
      amount: paid,
      paidOn: day,
      method: 'Online (Razorpay)',
      reference: payId,
    }] : undefined,
  };
}
