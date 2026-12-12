import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import {
  LayoutDashboard, FileText, FileCheck2, Boxes, Users, CreditCard, BarChart3, Settings, CircleHelp,
  Search, ChevronDown, PanelLeftClose, PanelLeftOpen, DatabaseBackup, GraduationCap, LogOut,
} from 'lucide-react';
import { useNavStore, type AppModule, type InvoicesRequest } from '../../store/useNavStore';
import { useSystemStore } from '../../store/useSystemStore';
import { listDrafts } from '../../lib/db';
import { signOut } from '../../lib/cloud';
import { EASE_OUT, reducedMotion } from '../../lib/motion';
import { RowMenu } from '../RowMenu';
import { toast } from '../../store/useToastStore';
import { friendlyError } from '../../lib/friendlyError';
import appLogo from '../../assets/logo.png';

interface NavItem { id: AppModule; label: string; icon: React.ComponentType<{ className?: string }> }

// Grouped the way the work flows
const GROUPS: { title: string; items: NavItem[] }[] = [
  {
    title: 'Billing',
    items: [
      { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
      { id: 'invoices', label: 'Invoices', icon: FileText },
      { id: 'quotations', label: 'Quotations', icon: FileCheck2 },
      { id: 'payments', label: 'Payments', icon: CreditCard },
    ],
  },
  { title: 'Masters', items: [{ id: 'products', label: 'Products', icon: Boxes }, { id: 'customers', label: 'Customers', icon: Users }] },
  { title: 'Insights', items: [{ id: 'reports', label: 'Reports', icon: BarChart3 }] },
];
const BOTTOM: NavItem[] = [{ id: 'help', label: 'Help', icon: CircleHelp }, { id: 'settings', label: 'Settings', icon: Settings }];

type InvoiceTab = NonNullable<InvoicesRequest['tab']>;
const INVOICE_TABS: { id: InvoiceTab; label: string }[] = [
  { id: 'issued', label: 'Issued' }, { id: 'drafts', label: 'Drafts' }, { id: 'parked', label: 'Parked' },
  { id: 'credits', label: 'Credit Notes' }, { id: 'debits', label: 'Debit Notes' }, { id: 'others', label: 'Challans & Proforma' },
  { id: 'online', label: 'Online Store' }, { id: 'trash', label: 'Recycle Bin' },
];

const EXPANDED = 208;
const COLLAPSED = 64;

const itemClass = (active: boolean, collapsed: boolean) =>
  `relative z-[1] flex w-full items-center h-8 rounded text-sm ${collapsed ? 'justify-center' : 'gap-3 px-3'} ${
    active ? 'font-semibold text-ink' : 'text-ink-2 hover:text-ink hover:bg-ink/5'
  }`;

export const Sidebar: React.FC = () => {
  const { currentModule, setCurrentModule, openInvoices, invoicesTab, setPaletteOpen, setTourOpen, activeInvoiceDraftId } = useNavStore();
  const { cloud, deviceInfo, docsVersion, prefs, updatePrefs, refreshCloud, setBackup, pendingUploads } = useSystemStore();
  const logo = useSystemStore((s) => s.company.logo);
  const tradeName = useSystemStore((s) => s.company.tradeName);
  const collapsed = prefs.sidebarCollapsed;

  const aside = useRef<HTMLElement>(null);
  const nav = useRef<HTMLElement>(null);
  const pill = useRef<HTMLDivElement>(null);
  const sub = useRef<HTMLDivElement>(null);
  const placed = useRef(false);
  const widthSet = useRef(false);
  const [open, setOpen] = useState(currentModule === 'invoices');
  const [parked, setParked] = useState(0);

  // Parked bills: the badge on Invoices, so a bill set aside for a waiting customer is not forgotten
  useEffect(() => {
    listDrafts('invoice', true).then((d) => setParked(d.length)).catch(() => undefined);
  }, [currentModule, docsVersion, activeInvoiceDraftId, invoicesTab]);

  // Landing on Invoices opens its tabs
  useEffect(() => { if (currentModule === 'invoices') setOpen(true); }, [currentModule]);

  // Rail and full width: one tween, instant on first paint and for reduced motion
  useLayoutEffect(() => {
    if (!aside.current) return;
    const width = collapsed ? COLLAPSED : EXPANDED;
    gsap.to(aside.current, { width, duration: !widthSet.current || reducedMotion() ? 0 : 0.22, ease: EASE_OUT, overwrite: 'auto' });
    widthSet.current = true;
  }, [collapsed]);

  // Tabs slide open and shut
  useLayoutEffect(() => {
    if (!sub.current) return;
    const show = open && !collapsed;
    gsap.to(sub.current, { height: show ? 'auto' : 0, opacity: show ? 1 : 0, duration: placed.current && !reducedMotion() ? 0.2 : 0, ease: EASE_OUT, overwrite: 'auto' });
  }, [open, collapsed]);

  // The highlight glides to whichever item is current
  const parentActive = currentModule === 'invoices' && (collapsed || !open);
  const place = () => {
    const el = nav.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!el || !pill.current) { if (pill.current) gsap.set(pill.current, { opacity: 0 }); return; }
    gsap.to(pill.current, { x: el.offsetLeft, y: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight, opacity: 1, duration: placed.current && !reducedMotion() ? 0.26 : 0, ease: EASE_OUT, overwrite: 'auto' });
    placed.current = true;
  };
  useLayoutEffect(place, [currentModule, invoicesTab, open, collapsed]);
  useEffect(() => { const t = window.setTimeout(place, 240); return () => window.clearTimeout(t); }, [open, collapsed, parked]); // after the tabs finish moving

  const go = (id: AppModule) => setCurrentModule(id);
  const toggleCollapsed = () => updatePrefs({ sidebarCollapsed: !collapsed }).catch((e) => toast.error(friendlyError(e)));

  const navButton = ({ item, badge, onClick, trailing, active, expanded }: { item: NavItem; badge?: number; onClick?: () => void; trailing?: React.ReactNode; active?: boolean; expanded?: boolean }) => {
    const Icon = item.icon;
    const isActive = active ?? currentModule === item.id;
    return (
      <button
        key={item.id}
        data-tour={`nav-${item.id}`}
        onClick={onClick ?? (() => go(item.id))}
        aria-current={isActive ? 'page' : undefined}
        aria-expanded={expanded}
        aria-label={collapsed ? item.label : undefined}
        title={collapsed ? item.label : undefined}
        className={itemClass(isActive, collapsed)}
      >
        <Icon className={`h-4 w-4 shrink-0 ${isActive ? 'text-accent' : ''}`} aria-hidden />
        {!collapsed && <span className="flex-1 truncate text-left">{item.label}</span>}
        {!collapsed && badge ? <span className="rounded bg-ink/10 px-1.5 text-xs font-medium tabular-nums text-ink-2">{badge}</span> : null}
        {!collapsed && trailing}
        {collapsed && badge ? <span aria-hidden className="absolute right-2 top-1.5 h-1.5 w-1.5 rounded-full bg-accent" /> : null}
      </button>
    );
  };

  const hostname = deviceInfo?.hostname ?? 'This computer';
  const signedIn = cloud === 'approved' || cloud === 'pending' || cloud === 'revoked';
  const menu = [
    {
      label: 'Back up now', icon: DatabaseBackup,
      onClick: () => { window.electronAPI.backupRunNow().then((s) => { setBackup(s); if (s.lastError) toast.error(`Backup failed. ${friendlyError(s.lastError)}`); else toast.success('Backup saved.'); }); },
    },
    { label: 'Start tutorial', icon: GraduationCap, onClick: () => setTourOpen(true) },
    ...(signedIn ? [{ label: 'Sign out of cloud', icon: LogOut, danger: true, onClick: () => { signOut().then(refreshCloud).catch((e) => toast.error(friendlyError(e))); } }] : []),
  ];

  return (
    <aside ref={aside} aria-label="Sidebar" className="shrink-0 overflow-hidden bg-sidebar border-r border-line flex flex-col justify-between h-full" style={{ width: collapsed ? COLLAPSED : EXPANDED }}>
      <div className="min-h-0 overflow-y-auto overflow-x-hidden">
        {/* Brand */}
        <div className={`flex items-center gap-3 border-b border-line ${collapsed ? 'justify-center px-2 py-4' : 'px-4 py-4'}`}>
          <img src={logo || appLogo} alt="" width={32} height={32} className="h-8 w-8 shrink-0 rounded object-contain" />
          {!collapsed && (
            <div className="min-w-0">
              <div className="text-sm font-semibold leading-tight">Skyro Biller</div>
              <div className="truncate text-xs leading-tight text-ink-2">{tradeName}</div>
            </div>
          )}
        </div>

        {/* Search opens the command palette (Ctrl+K) */}
        <div className="px-2 pt-3">
          <button
            onClick={() => setPaletteOpen(true)}
            aria-label="Search and commands"
            title={collapsed ? 'Search (Ctrl+K)' : undefined}
            className={`flex h-9 w-full items-center rounded border border-line bg-surface text-sm text-ink-3 hover:border-ink/25 hover:text-ink-2 ${collapsed ? 'justify-center' : 'gap-2 px-3'}`}
          >
            <Search className="h-4 w-4 shrink-0" aria-hidden />
            {!collapsed && <span className="flex-1 text-left">Search…</span>}
            {!collapsed && <kbd className="rounded bg-ink/10 px-1.5 py-0.5 text-[11px] font-medium text-ink-2">Ctrl K</kbd>}
          </button>
        </div>

        <nav ref={nav} aria-label="Modules" data-tour="sidebar-nav" className="relative px-2 py-3">
          <div ref={pill} aria-hidden className="pointer-events-none absolute left-0 top-0 z-0 rounded border border-line bg-surface" style={{ opacity: 0, height: 32, width: 192 }} />
          {GROUPS.map((group, g) => (
            <div key={group.title} className={g > 0 ? 'mt-4' : ''}>
              {collapsed
                ? (g > 0 && <hr className="mx-2 mb-2 border-line" />)
                : <div className="px-3 pb-1 text-xs font-medium text-ink-3">{group.title}</div>}
              <div className="space-y-px">
                {group.items.map((item) => item.id !== 'invoices' ? navButton({ item }) : (
                  <div key={item.id}>
                    {navButton({
                      item,
                      badge: parked,
                      active: parentActive,
                      expanded: collapsed ? undefined : open,
                      onClick: () => { if (collapsed) openInvoices({ tab: 'issued' }); else { setOpen((o) => !o); if (currentModule !== 'invoices') openInvoices({ tab: 'issued' }); } },
                      trailing: <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-ink-3 transition-transform duration-200 ${open ? '' : '-rotate-90'}`} aria-hidden />,
                    })}
                    {/* Its tabs, one click each; a hairline guides the eye down them */}
                    <div ref={sub} style={{ height: open && !collapsed ? 'auto' : 0, opacity: open && !collapsed ? 1 : 0 }} className="overflow-hidden" aria-hidden={!open || collapsed}>
                      <div className="ml-5 border-l border-line pl-2 pt-px">
                        {INVOICE_TABS.map((tab) => {
                          const active = currentModule === 'invoices' && invoicesTab === tab.id;
                          return (
                            <button
                              key={tab.id}
                              tabIndex={open && !collapsed ? 0 : -1}
                              onClick={() => openInvoices({ tab: tab.id })}
                              aria-current={active && open && !collapsed ? 'page' : undefined}
                              className={`relative z-[1] flex h-7 w-full items-center justify-between rounded px-2 text-[13px] ${active ? 'font-semibold text-ink' : 'text-ink-2 hover:text-ink hover:bg-ink/5'}`}
                            >
                              <span className="truncate">{tab.label}</span>
                              {tab.id === 'parked' && parked > 0 && <span className="text-xs tabular-nums text-ink-3">{parked}</span>}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </nav>
      </div>

      {/* Help and Settings, then this computer */}
      <div className="border-t border-line bg-ink/[0.03]">
        <div className="space-y-px px-2 pt-2">
          {BOTTOM.map((item) => navButton({ item }))}
        </div>
        <div className={`flex items-center gap-2 border-t border-line p-2 mt-2 ${collapsed ? 'flex-col' : ''}`}>
          <div className={`flex min-w-0 flex-1 items-center gap-2 rounded border border-line bg-surface p-1.5 ${collapsed ? 'justify-center border-transparent bg-transparent p-0' : ''}`} title={collapsed ? `${hostname} · ${cloud === 'approved' ? 'Cloud billing' : 'Local data'}${pendingUploads ? ` · ${pendingUploads} offline to upload` : ''}` : undefined}>
            <span aria-hidden className="grid h-7 w-7 shrink-0 place-items-center rounded bg-accent/15 text-xs font-semibold text-accent">{hostname.slice(0, 1).toUpperCase()}</span>
            {!collapsed && (
              <>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-medium leading-tight">{hostname}</div>
                  <div className="truncate text-xs leading-tight text-ink-2">{cloud === 'approved' ? 'Cloud billing' : 'Local data'}
                    {pendingUploads > 0 && <span className="badge badge-warn ml-1" title="Offline bills waiting to upload">{pendingUploads} to upload</span>}</div>
                </div>
                <RowMenu label="This computer" items={menu} above />
              </>
            )}
          </div>
          <button onClick={toggleCollapsed} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} className="btn btn-icon">
            {collapsed ? <PanelLeftOpen className="h-4 w-4" aria-hidden /> : <PanelLeftClose className="h-4 w-4" aria-hidden />}
          </button>
        </div>
      </div>
    </aside>
  );
};
