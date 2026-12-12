// Document numbers, mirroring the backend (apps/backend/src/lib/billing.ts): online SKY/2026-27/0001, offline S03/2026-27/0001.
// Kept free of Electron and DOM imports so scripts/numbering.check.ts can load it under Node.

export type DocKind = 'invoice' | 'credit_note' | 'debit_note' | 'challan' | 'proforma';
export const DOC_KINDS: readonly DocKind[] = ['invoice', 'credit_note', 'debit_note', 'challan', 'proforma'];

// Kind letter of a counter's offline series: S03 is terminal 03's invoices
export const OFFLINE_LETTER: Record<DocKind, string> = { invoice: 'S', credit_note: 'C', debit_note: 'D', challan: 'L', proforma: 'P' };

export function offlineSeriesFor(kind: DocKind, terminalNo: number): string {
  const letter = OFFLINE_LETTER[kind];
  if (!letter) throw new Error(`Unknown document kind: ${kind}`);
  if (!Number.isInteger(terminalNo) || terminalNo < 1 || terminalNo > 99) throw new Error('Terminal number must be 1 to 99');
  return letter + String(terminalNo).padStart(2, '0');
}

// CGST Rule 46(b): a document number is at most 16 characters
export const GST_NUMBER_LIMIT = 16;

export const formatNumber = (series: string, financialYear: string, seq: number): string =>
  `${series}/${financialYear}/${String(seq).padStart(4, '0')}`;

export function parseNumber(number: string): { series: string; financialYear: string; seq: number } | null {
  const m = /^([A-Z0-9]{1,3})\/(\d{4}-\d{2})\/(\d{1,6})$/.exec(number);
  if (!m || Number(m[3]) < 1) return null;
  return { series: m[1], financialYear: m[2], seq: Number(m[3]) };
}

// `S03` -> terminal 3; an online series such as SKY gives null
export const offlineTerminalOf = (series: string): number | null => {
  const m = /^[SCDLP](\d{2})$/.exec(series);
  return m ? Number(m[1]) : null;
};

// The local tables are unique on (financial year, serial) per kind, and an offline serial 1 would meet online serial 1.
// So an offline document keeps its printed number but is stored with the serial lifted by its terminal: S03 serial 5 -> 3000005.
export function localSeq(number: string, seq: number): number {
  const terminal = offlineTerminalOf(number.split('/')[0]);
  return terminal ? terminal * 1_000_000 + seq : seq;
}
