import React, { useEffect, useRef, useState } from 'react';
import { Maximize2, Printer, FileDown, MessageCircle, Mail } from 'lucide-react';
import { Modal } from '../../components/Modal';
import { documentHtml, buildLook, savePdf, type PrintableDocument } from '../../lib/pdf';
import { loadProfiles, printWithProfiles, type PrintProfile } from '../../lib/printing';
import { BusyLabel } from '../../components/BusyLabel';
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

// Full-screen review of the document, with print and PDF. The preview here is the print preview.
// Print goes to every ticked print profile at once (Settings > Printing), e.g. the A4 bill and a receipt.
export const PreviewModal: React.FC<{ doc: PrintableDocument; html: string; company: Company; onClose: () => void; onError: (e: unknown) => void; children?: React.ReactNode }> = ({ doc, html, company, onClose, onError, children }) => {
  const [profiles, setProfiles] = useState<PrintProfile[]>([]);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [printing, setPrinting] = useState(false);

  useEffect(() => {
    loadProfiles().then((list) => { setProfiles(list); setTicked(new Set(list.filter((p) => p.auto).map((p) => p.id))); }).catch(() => undefined);
  }, []);

  const toggle = (id: string) => setTicked((prev) => { const next = new Set(prev); if (!next.delete(id)) next.add(id); return next; });
  const print = () => {
    setPrinting(true);
    printWithProfiles(doc, company, profiles.filter((p) => ticked.has(p.id)))
      .catch(onError)
      .finally(() => setPrinting(false));
  };
  // Sends the PDF to the customer: save it, then open the chat or mail draft with the amount and UPI details filled in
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

  return (
    <Modal wide title={`${doc.title} · ${doc.number}`} onClose={onClose}>
      <iframe title={`${doc.title} ${doc.number}`} sandbox="" srcDoc={html} className="w-full h-[68vh] rounded border border-line bg-white" />
      <div className="flex flex-wrap items-center justify-end gap-2 pt-4">
        {children}
        {profiles.length > 0 && (
          <fieldset className="mr-auto flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
            <legend className="sr-only">Print to</legend>
            <span className="text-ink-2">Print to</span>
            {profiles.map((p) => (
              <label key={p.id} className="flex items-center gap-1.5">
                <input type="checkbox" checked={ticked.has(p.id)} onChange={() => toggle(p.id)} />
                {p.name}
              </label>
            ))}
          </fieldset>
        )}
        <button onClick={print} disabled={printing || ticked.size === 0} title={ticked.size === 0 ? 'Tick at least one printer profile' : undefined} className="btn">
          <Printer className="h-4 w-4" aria-hidden />
          {printing ? <BusyLabel>Printing…</BusyLabel> : ticked.size > 1 ? `Print to ${ticked.size}` : 'Print'}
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
