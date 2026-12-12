import React from 'react';
import { useSystemStore } from '../../store/useSystemStore';

// The store is reached through the billing server with this computer's cloud login, so there is nothing to type in here
export const StoreSection: React.FC<{ hidden: boolean }> = ({ hidden }) => {
  const cloud = useSystemStore((s) => s.cloud);
  const linked = cloud === 'approved';
  return (
    <section data-section="store" hidden={hidden} className="card p-4 space-y-4 max-w-3xl">
      <h2 className="text-base font-semibold tracking-tight">Online Store</h2>
      <p className="text-sm">
        <span className={`badge ${linked ? 'badge-success' : 'badge-warn'}`}>{linked ? 'Linked' : 'Not linked'}</span>{' '}
        {linked ? 'Online orders, the web catalogue and website stock come through the billing server.'
          : cloud === 'pending' ? 'This computer is waiting for the owner to approve it. The store link starts then.'
          : 'Set up this computer under Settings > Cloud Billing to link the online store.'}
      </p>
      <p className="text-xs text-ink-3">Online orders appear in Invoices &gt; Online Store as SKYW tax invoices, a separate series from counter bills. No store address or key is kept on this computer.</p>
    </section>
  );
};
