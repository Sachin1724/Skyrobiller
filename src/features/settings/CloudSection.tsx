import { BusyLabel } from '../../components/BusyLabel';
import React, { useState } from 'react';
import { useSystemStore } from '../../store/useSystemStore';
import { setupWithCode, signOut } from '../../lib/cloud';
import { uploadLegacyDocuments, uploadPendingDocuments } from '../../lib/db';
import { toast } from '../../store/useToastStore';
import { friendlyError } from '../../lib/friendlyError';

export const CloudSection: React.FC<{ hidden: boolean }> = ({ hidden }) => {
  const { cloud, terminal, pendingUploads, deviceInfo, refreshCloud, bumpDocs } = useSystemStore();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async (job: () => Promise<unknown>) => {
    setBusy(true);
    try { await job(); await refreshCloud(); } catch (e) { toast.error(friendlyError(e)); } finally { setBusy(false); }
  };

  return (
    <section data-section="cloud" hidden={hidden} className="card p-4 space-y-4 max-w-3xl">
      <h2 className="text-base font-semibold tracking-tight">Cloud Billing</h2>
      {cloud === 'off' || cloud === 'signed_out' ? (
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run(async () => { await setupWithCode(code, { hostname: deviceInfo?.hostname ?? 'Unknown', machineId: deviceInfo?.machineId ?? 'UNKNOWN-DEVICE', appVersion: deviceInfo?.appVersion }); setCode(''); }); }}>
          <p className="text-xs text-ink-2">The owner creates this computer under Terminals in the Skyrostore admin and gets a one-time setup code. Paste it here once; the computer is approved automatically. Until then every invoice is numbered on this computer only.</p>
          <label className="label">Setup code<input className="field font-mono" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" spellCheck={false} placeholder="SKY2-…" required /></label>
          <button type="submit" disabled={busy} className="btn btn-primary">{busy ? <BusyLabel>Setting up…</BusyLabel> : 'Set up this computer'}</button>
        </form>
      ) : (
        <div className="space-y-4">
          <p className="text-sm">
            <b>{terminal?.name ?? deviceInfo?.hostname ?? 'This computer'}</b>{terminal ? ` (counter ${String(terminal.number).padStart(2, '0')})` : ''}{' '}
            <span className={`badge ${cloud === 'approved' ? 'badge-success' : 'badge-warn'}`}>{cloud === 'approved' ? 'Approved' : cloud === 'pending' ? 'Waiting for approval' : 'Blocked'}</span>
          </p>
          <p className="text-sm text-ink-2">
            {cloud === 'approved' && 'Invoices are numbered by the billing server and appear on every counter.'}
            {cloud === 'pending' && 'The owner has to approve this computer in the admin before it can bill in the cloud.'}
            {cloud === 'revoked' && 'The owner has blocked this computer.'}
          </p>
          {pendingUploads > 0 && (
            <p className="text-sm"><span className="badge badge-warn">{pendingUploads} offline {pendingUploads === 1 ? 'bill' : 'bills'} waiting to upload</span>{' '}
              <span className="text-xs text-ink-2">They go up by themselves when the billing server answers.</span></p>
          )}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => run(async () => undefined)} className="btn">Refresh status</button>
            {cloud === 'approved' && pendingUploads > 0 && (
              <button type="button" disabled={busy} className="btn" onClick={() => run(async () => { await uploadPendingDocuments(); bumpDocs(); })}>Upload now</button>
            )}
            {cloud === 'approved' && (
              <button type="button" disabled={busy} className="btn" onClick={() => run(async () => { const n = await uploadLegacyDocuments(); bumpDocs(); toast.success(`${n} earlier bills are in the cloud.`); })}>Upload old bills</button>
            )}
            <button type="button" disabled={busy} onClick={() => run(signOut)} className="btn">Sign out</button>
          </div>
          {cloud === 'approved' && <p className="text-xs text-ink-3">"Upload old bills" is for bills made on this computer before it joined the cloud. Run it once; running it again skips what is already uploaded. Their payments are shared with the other counters once the bills are uploaded.</p>}
        </div>
      )}
    </section>
  );
};
