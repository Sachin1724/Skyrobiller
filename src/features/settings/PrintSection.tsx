import React, { useEffect, useState } from 'react';
import { Plus, Printer, Trash2 } from 'lucide-react';
import { loadProfiles, saveProfiles, newProfile, printWithProfiles, WINDOWS_DEFAULT, ASK_EACH_TIME, type PrintProfile } from '../../lib/printing';
import { TEMPLATES, type PrintableDocument } from '../../lib/pdf';
import { computeInvoice } from '../../lib/gst';
import { useSystemStore, type Company } from '../../store/useSystemStore';
import { toast } from '../../store/useToastStore';
import { friendlyError } from '../../lib/friendlyError';
import { BusyLabel } from '../../components/BusyLabel';
import { todayISO } from '../../lib/utils';

type PrinterInfo = { name: string; displayName: string; isDefault: boolean };

// A small made-up bill, so a profile can be tried on its real printer without touching an invoice
function sampleDocument(company: Company): PrintableDocument {
  const items = [{ sku: 'TEST', description: 'Test print', hsnCode: '0000', unit: 'PCS', qty: 1, rate: 100, discountPct: 0, gstRate: 18 }];
  return {
    title: 'Tax Invoice', number: 'TEST PRINT', date: todayISO(), secondDateLabel: 'Due Date', secondDate: todayISO(), company,
    customer: { id: 'test', businessName: 'Sample customer', contactPerson: '', gstin: '', email: '', phone: '', billingAddress: 'Sample address', stateCode: company.stateCode, stateName: company.stateName, pincode: '000000', paymentTermsDays: 0 },
    items, totals: computeInvoice(items, company.stateCode, company.stateCode), notes: 'This is a test print. It is not an invoice.',
  };
}

// Where documents go when printed. Profiles belong to this computer: printer names differ from one counter to the next.
export const PrintSection: React.FC<{ hidden: boolean }> = ({ hidden }) => {
  const company = useSystemStore((s) => s.company);
  const [profiles, setProfiles] = useState<PrintProfile[]>([]);
  const [printers, setPrinters] = useState<PrinterInfo[]>([]);
  const [testing, setTesting] = useState('');

  useEffect(() => {
    loadProfiles().then(setProfiles).catch((e) => toast.error(friendlyError(e)));
    window.electronAPI.listPrinters().then(setPrinters).catch(() => undefined);
  }, []);

  // Every change is saved at once, like the other settings that apply straight away
  const commit = (next: PrintProfile[]) => { setProfiles(next); saveProfiles(next).catch((e) => toast.error(`Not saved. ${friendlyError(e)}`)); };
  const change = (id: string, patch: Partial<PrintProfile>) => commit(profiles.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  const test = (p: PrintProfile) => {
    setTesting(p.id);
    printWithProfiles(sampleDocument(company), company, [p]).catch((e) => toast.error(friendlyError(e))).finally(() => setTesting(''));
  };

  return (
    <section data-section="printing" hidden={hidden} className="card p-4 space-y-4 max-w-3xl">
      <h2 className="text-base font-semibold tracking-tight">Printing</h2>
      <p className="text-xs text-ink-2">
        A profile is a printer, a page look and a copy count. Print sends the bill to every profile you tick, at the same time: for example the A4 invoice to the main printer and a receipt to the thermal printer.
        Printers shared on your network appear in the list once Windows can see them. These profiles belong to this computer.
      </p>

      <div className="space-y-3">
        {profiles.map((p) => (
          <fieldset key={p.id} className="space-y-3 rounded border border-line p-3">
            <legend className="px-1 text-xs font-medium text-ink-2">{p.name || 'Profile'}</legend>
            <div className="grid grid-cols-2 gap-3">
              <label className="label">Name<input className="field" value={p.name} onChange={(e) => change(p.id, { name: e.target.value })} autoComplete="off" /></label>
              <label className="label">Printer
                <select className="field" value={p.printer} onChange={(e) => change(p.id, { printer: e.target.value })}>
                  <option value={WINDOWS_DEFAULT}>Windows default printer</option>
                  {printers.map((x) => <option key={x.name} value={x.name}>{x.displayName}{x.isDefault ? ' (default)' : ''}</option>)}
                  <option value={ASK_EACH_TIME}>Ask each time (Windows dialog)</option>
                  {p.printer && p.printer !== WINDOWS_DEFAULT && !printers.some((x) => x.name === p.printer) && <option value={p.printer}>{p.printer} (not found)</option>}
                </select>
              </label>
              <label className="label">Page look
                <select className="field" value={p.look} onChange={(e) => change(p.id, { look: e.target.value as PrintProfile['look'] })}>
                  <option value="design">Invoice design (A4, from the Invoice Design tab)</option>
                  {Object.entries(TEMPLATES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                </select>
              </label>
              <label className="label">Copies
                <input className="field num" type="number" min={1} max={20} value={p.copies} onChange={(e) => change(p.id, { copies: Math.min(20, Math.max(1, Math.floor(Number(e.target.value)) || 1)) })} />
              </label>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={p.auto} onChange={(e) => change(p.id, { auto: e.target.checked })} />
                Print here automatically on Issue &amp; Print
              </label>
              <div className="flex gap-2">
                <button type="button" onClick={() => test(p)} disabled={testing === p.id} className="btn">
                  <Printer className="h-4 w-4" aria-hidden />
                  {testing === p.id ? <BusyLabel>Printing…</BusyLabel> : 'Test print'}
                </button>
                <button type="button" onClick={() => commit(profiles.filter((x) => x.id !== p.id))} disabled={profiles.length < 2} title={profiles.length < 2 ? 'Keep at least one profile' : undefined} className="btn btn-danger" aria-label={`Delete ${p.name || 'profile'}`}>
                  <Trash2 className="h-4 w-4" aria-hidden />
                  Delete
                </button>
              </div>
            </div>
          </fieldset>
        ))}
      </div>

      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => commit([...profiles, newProfile({ name: 'Receipt printer', look: 'thermal80' })])} className="btn">
          <Plus className="h-4 w-4" aria-hidden />
          Add receipt printer
        </button>
        <button type="button" onClick={() => commit([...profiles, newProfile({ name: `Profile ${profiles.length + 1}` })])} className="btn">
          <Plus className="h-4 w-4" aria-hidden />
          Add profile
        </button>
      </div>
    </section>
  );
};
