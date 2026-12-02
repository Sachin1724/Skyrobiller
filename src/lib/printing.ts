// Print profiles: a printer, a page look and a copy count, kept on this computer (printer names are local to it).
// One Print sends the document through every chosen profile at once, e.g. the A4 bill to the main printer and a receipt to the thermal one.
// Type-only static imports of the renderer stores keep this file loadable under Node for scripts/db.check.ts.
import { getSetting, setSetting } from './db.ts';
import { buildLook, documentHtml, savedPrinter, type PrintableDocument } from './pdf.ts';
import { useToastStore } from '../store/useToastStore.ts';
import type { Company } from '../store/useSystemStore';
import type { TemplateId } from './pdf.ts';

export const WINDOWS_DEFAULT = '__default__'; // whatever Windows has as its default printer, silently
export const ASK_EACH_TIME = ''; // the Windows print dialog

export interface PrintProfile {
  id: string;
  name: string;
  printer: string; // WINDOWS_DEFAULT, ASK_EACH_TIME, or an installed printer's device name (network and shared printers included)
  look: 'design' | TemplateId; // 'design' = Settings > Invoice Design
  copies: number; // physical copies of the whole print, 1 to 20
  auto: boolean; // used by Issue & Print and the Print command without a choice
}

const KEY = 'printProfiles';
export const newProfile = (over: Partial<PrintProfile> = {}): PrintProfile => ({
  id: crypto.randomUUID(), name: 'New profile', printer: WINDOWS_DEFAULT, look: 'design', copies: 1, auto: false, ...over,
});

// First run: one profile that behaves like before (the remembered printer, else the Windows default)
export async function loadProfiles(): Promise<PrintProfile[]> {
  const saved = await getSetting<PrintProfile[]>(KEY);
  if (saved && saved.length > 0) return saved;
  return [newProfile({ id: 'main', name: 'Main printer', printer: savedPrinter() || WINDOWS_DEFAULT, auto: true })];
}
export const saveProfiles = (profiles: PrintProfile[]) => setSetting(KEY, profiles);

export interface PrintOutcome { profile: string; ok: boolean; error?: string; fellBack?: boolean }

// Sends the document through each profile in parallel. One profile failing never stops the others.
// Resolves with what happened to each; the caller decides how to tell the user (printWithProfiles does it for you).
export async function printThrough(doc: PrintableDocument, company: Company, profiles: PrintProfile[]): Promise<PrintOutcome[]> {
  const chosen = profiles.length > 0 ? profiles : [newProfile({ id: 'windows', name: 'Windows default' })];
  const installed = await window.electronAPI.listPrinters().catch(() => []);
  const base = await buildLook(doc, company);
  return Promise.all(chosen.map(async (p): Promise<PrintOutcome> => {
    try {
      // A saved printer that is no longer installed falls back to the Windows default
      const known = p.printer === WINDOWS_DEFAULT || p.printer === ASK_EACH_TIME || installed.some((x) => x.name === p.printer);
      const printer = known ? p.printer : WINDOWS_DEFAULT;
      const template = p.look === 'design' ? base.template : p.look;
      const thermal = template === 'thermal80';
      const look = { ...base, template, copies: thermal ? [''] : base.copies }; // a receipt is one unmarked copy
      const res = await window.electronAPI.printHtml({
        htmlContent: documentHtml(doc, look),
        deviceName: printer && printer !== WINDOWS_DEFAULT ? printer : undefined,
        silent: printer !== ASK_EACH_TIME,
        copies: Math.min(20, Math.max(1, p.copies)),
        paperMm: thermal ? 80 : undefined,
      });
      if (!res.success) throw new Error(res.error);
      return { profile: p.name, ok: true, fellBack: !known };
    } catch (e) {
      return { profile: p.name, ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }));
}

// Prints and says what happened: a success toast naming where it went, and an error for any profile that failed
export async function printWithProfiles(doc: PrintableDocument, company: Company, profiles: PrintProfile[]): Promise<void> {
  const out = await printThrough(doc, company, profiles);
  const sent = out.filter((o) => o.ok);
  const failed = out.filter((o) => !o.ok);
  const toast = useToastStore.getState().push;
  if (sent.length > 0) {
    const names = sent.map((o) => o.profile).join(' and ');
    const fell = sent.some((o) => o.fellBack) ? ' (a saved printer was missing, so the Windows default was used)' : '';
    toast('success', `${doc.number} sent to ${names}.${fell}`);
  }
  if (failed.length > 0) throw new Error(`Printing failed on ${failed.map((o) => `${o.profile}: ${o.error}`).join('; ')}`);
}
