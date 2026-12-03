// Indian GST invoice maths (plan §5). All arithmetic in integer paise; results returned in rupees.

export interface InvoiceLine {
  productId?: string;
  catalogRate?: number; // catalogue price when the line was picked; differs from rate after an override
  sku: string;
  description: string;
  hsnCode: string;
  unit: string;
  qty: number;
  rate: number;
  discountPct: number;
  gstRate: number;
  taxInclusive?: boolean; // rate already contains GST: the taxable value is backed out of it
  serialNumbers?: string; // printed under the item (flight controllers, GPS units, warranty)
  freight?: boolean; // the freight and packing row, kept apart from products in the editor
}

// Order and delivery details printed on the document. Kept inside totals so they travel with every stored copy.
export interface InvoiceExtras {
  shipTo?: string; // delivery address when it differs from billing
  shipPin?: string;
  poNumber?: string;
  poDate?: string;
  ewayBill?: string;
  transporter?: string; // transporter or courier, with tracking number
  vehicleNo?: string;
  proforma?: boolean; // quotations only: print as a Proforma Invoice
}

export interface InvoiceTotals {
  intraState: boolean;
  lineTaxable: number[]; // after discount, before tax
  lineTotals: number[]; // taxable + tax per line
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  roundOff: number;
  total: number;
  extras?: InvoiceExtras;
}

export function computeInvoice(lines: InvoiceLine[], sellerStateCode: string, placeOfSupplyCode: string, extras?: InvoiceExtras): InvoiceTotals {
  const intraState = sellerStateCode === placeOfSupplyCode;
  let taxable = 0, cgst = 0, sgst = 0, igst = 0;
  const lineTaxable: number[] = [];

  const lineTotals = lines.map((l) => {
    const gross = Math.round(l.qty * l.rate * (100 - l.discountPct)); // rupees * 100 = paise
    // Tax-inclusive: the line's amount is fixed, so tax is what is left after the taxable value is backed out
    const t = l.taxInclusive ? Math.round((gross * 100) / (100 + l.gstRate)) : gross;
    const full = l.taxInclusive ? gross - t : Math.round((t * l.gstRate) / 100);
    const half = l.taxInclusive ? Math.round(full / 2) : Math.round((t * l.gstRate) / 200);
    taxable += t;
    lineTaxable.push(t / 100);
    if (intraState) { cgst += half; sgst += half; } else { igst += full; }
    return (t + (intraState ? half * 2 : full)) / 100;
  });

  const raw = taxable + cgst + sgst + igst;
  const total = Math.round(raw / 100) * 100;
  return {
    intraState,
    lineTaxable,
    lineTotals,
    taxable: taxable / 100,
    cgst: cgst / 100,
    sgst: sgst / 100,
    igst: igst / 100,
    roundOff: (total - raw) / 100,
    total: total / 100,
    ...(extras && { extras }),
  };
}

// Skyrostore keeps every amount in paise, and its prices include GST (its own customer invoice splits the paid total).
// So a store price is paise / 100 with the GST taken out, to match what the customer paid.
export function storeRate(unitPricePaise: number, gstRate: number): number {
  return Math.round((unitPricePaise / 100 / (1 + gstRate / 100)) * 100) / 100;
}
export const rupeesFromPaise = (paise: number): number => Math.round(paise) / 100;
