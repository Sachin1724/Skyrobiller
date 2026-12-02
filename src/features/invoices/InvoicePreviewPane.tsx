import React, { useEffect, useRef, useState } from 'react';
import { Maximize2, Printer, FileDown, MessageCircle, Mail } from 'lucide-react';
import { Modal } from '../../components/Modal';
import { documentHtml, buildLook, printDocument, savePdf, savedPrinter, setSavedPrinter, type PrintableDocument } from '../../lib/pdf';
import { toast } from '../../store/useToastStore';
import type { Company } from '../../store/useSystemStore';

const A4_W = 794;
const A4_H = 1123;
const REFRESH_MS = 250;

// The document as it would print, rebuilt shortly after the last keystroke. `doc` is null until there is enough to show.
export function useDocumentHtml(doc: PrintableDocument | null, company: Company): string {
  const [html, setHtml] = useState('');
  useEffect(() => {
    if (!doc) { setHtml(''); return; }
    let stale = false;
    const t = window.setTimeout(() => {
      buildLook(doc, company).then((look) => { if (!stale) setHtml(documentHtml(doc, look)); }).catch(() => {});
    }, REFRESH_MS);
    return () => { stale = true; window.clearTimeout(t); };
  }, [doc, company]);
  return html;
}

// Side-by-side live preview: the A4 page scaled to fit the pane width
export const InvoicePreviewPane: React.FC<{ html: string; emptyText: string; onExpand: () => void }> = ({ html, emptyText, onExpand }) => {
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.5);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => setScale(el.clientWidth / A4_W);
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <aside aria-label="Live preview" className="card p-3 space-y-2 sticky top-4">
      <div className="flex items-center justify-between">
        <span className="text-sm font-semibold tracking-tight">Live Preview</span>
        <button onClick={onExpand} disabled={!html} className="btn" title="Full screen preview">
          <Maximize2 className="h-4 w-4" aria-hidden />
          Full screen
        </button>
      </div>
      <div ref={box} className="w-full overflow-hidden rounded border border-line bg-white" style={{ height: A4_H * scale }}>
        {html ? (
          <iframe title="Live document preview" sandbox="" srcDoc={html} tabIndex={-1} className="origin-top-left pointer-events-none border-0" style={{ width: A4_W, height: A4_H, transform: `scale(${scale})` }} />
        ) : (
          <div className="flex h-full items-center justify-center p-6 text-center text-sm text-ink-2">{emptyText}</div>
        )}
      </div>
    </aside>
  );
};

type PrinterInfo = { name: string; displayName: string; isDefault: boolean };

// Full-screen review of the document, with print and PDF. The preview here is the print preview:
// a picked printer prints straight away, so the Windows dialog (which shows no preview for desktop apps) is skipped.
export const PreviewModal: React.FC<{ doc: PrintableDocument; html: string; company: Company; onClose: () => void; onError: (e: unknown) => void; children?: React.ReactNode }> = ({ doc, html, company, onClose, onError, children }) => {
  const [printers, setPrinters] = useState<PrinterInfo[]>([]);
  const [printer, setPrinter] = useState(savedPrinter);
  const [printing, setPrinting] = useState(false);
  const [copies, setCopies] = useState(1);

  useEffect(() => {
    window.electronAPI.listPrinters().then((list) => {
      setPrinters(list);
      // First visit: start on the Windows default printer; a remembered printer that is gone falls back to the dialog
      const saved = savedPrinter();
      const pick = saved && !list.some((p) => p.name === saved) ? '' : saved || list.find((p) => p.isDefault)?.name || '';
      setPrinter(pick);
      setSavedPrinter(pick);
    }).catch(() => {});
  }, []);

  // Save the PDF (it opens for the customer to be sent), then open the chat or mail draft with the amount and UPI details filled in
  const share = async (via: 'whatsapp' | 'email') => {
    try {
      await savePdf(doc, company);
      const text = `${doc.title} ${doc.number} from ${company.legalName}. Amount ₹${(doc.balanceDue ?? doc.totals.total).toFixed(2)}.${company.upiId ? ` Pay by UPI: ${company.upiId}.` : ''} The PDF is attached.`;
      const phone = doc.customer.phone.replace(/\D/g, '').slice(-10);
      const url = via === 'whatsapp'
        ? `https://wa.me/91${phone}?text=${encodeURIComponent(text)}`
        : `mailto:${doc.customer.email}?subject=${encodeURIComponent(`${doc.title} ${doc.number}`)}&body=${encodeURIComponent(text)}`;
      if (!(await window.electronAPI.openLink(url))) throw new Error('Could not open the link.');
    } catch (e) { onError(e); }
  };
  const choose = (name: string) => { setPrinter(name); setSavedPrinter(name); };
  const print = () => {
    setPrinting(true);
    printDocument(doc, company, copies)
      .then(() => { if (printer) toast.success(`${doc.number}${copies > 1 ? ` (${copies} copies)` : ''} sent to ${printers.find((p) => p.name === printer)?.displayName || printer}.`); })
      .catch(onError)
      .finally(() => setPrinting(false));
  };

  return (
    <Modal wide title={`${doc.title} · ${doc.number}`} onClose={onClose}>
      <iframe title={`${doc.title} ${doc.number}`} sandbox="" srcDoc={html} className="w-full h-[68vh] rounded border border-line bg-white" />
      <div className="flex flex-wrap items-center justify-end gap-2 pt-4">
        {children}
        <label className="flex items-center gap-2 text-sm text-ink-2 mr-auto">
          Printer
          <select value={printer} onChange={(e) => choose(e.target.value)} className="field w-auto max-w-[16rem]">
            {printers.map((p) => <option key={p.name} value={p.name}>{p.displayName}{p.isDefault ? ' (default)' : ''}</option>)}
            <option value="">Ask each time (Windows dialog)</option>
          </select>
        </label>
        {printer && (
          <label className="flex items-center gap-2 text-sm text-ink-2">
            Copies
            <input type="number" min={1} max={20} value={copies} onChange={(e) => setCopies(Math.min(20, Math.max(1, Math.floor(Number(e.target.value)) || 1)))} className="field w-16 tabular-nums" />
          </label>
        )}
        <button onClick={print} disabled={printing} className="btn">
          <Printer className="h-4 w-4" aria-hidden />
          {printing ? 'Printing…' : 'Print'}
        </button>
        {doc.customer.phone.replace(/\D/g, '').length >= 10 && (
          <button onClick={() => share('whatsapp')} className="btn" title="Saves the PDF, then opens WhatsApp with the message ready">
            <MessageCircle className="h-4 w-4" aria-hidden />
            WhatsApp
          </button>
        )}
        {doc.customer.email && (
          <button onClick={() => share('email')} className="btn" title="Saves the PDF, then opens a mail draft; attach the saved file">
            <Mail className="h-4 w-4" aria-hidden />
            Email
          </button>
        )}
        <button onClick={() => savePdf(doc, company).catch(onError)} className="btn btn-primary">
          <FileDown className="h-4 w-4" aria-hidden />
          Save PDF
        </button>
      </div>
    </Modal>
  );
};
