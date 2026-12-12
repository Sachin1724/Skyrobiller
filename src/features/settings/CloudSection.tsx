import { BusyLabel } from '../../components/BusyLabel';
import React, { useState } from 'react';
import { useSystemStore } from '../../store/useSystemStore';
import { cloudConfigured, setupWithCode, signIn, signOut } from '../../lib/supabase';
import { uploadLegacyDocuments } from '../../lib/db';
import { toast } from '../../store/useToastStore';
import { friendlyError } from '../../lib/friendlyError';

export const CloudSection: React.FC<{ hidden: boolean }> = ({ hidden }) => {
  const { cloud, cloudEmail, deviceInfo, refreshCloud, bumpDocs } = useSystemStore();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [useEmail, setUseEmail] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = async (job: () => Promise<unknown>) => {
    setBusy(true);
    try { await job(); await refreshCloud(); } catch (e) { toast.error(friendlyError(e)); } finally { setBusy(false); }
  };

  return (
    <section data-section="cloud" hidden={hidden} className="card p-4 space-y-4 max-w-3xl">
      <h2 className="text-base font-semibold tracking-tight">Cloud Billing</h2>
      {!cloudConfigured ? (
        <p className="text-sm text-ink-2">Not set up. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to the .env file and rebuild. Until then every invoice is numbered on this computer only.</p>
      ) : cloud === 'signed_out' ? (
        <div className="space-y-4">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run(async () => { await setupWithCode(code, { hostname: deviceInfo?.hostname ?? 'Unknown', machineId: deviceInfo?.machineId ?? 'UNKNOWN-DEVICE' }); setCode(''); }); }}>
          <p className="text-xs text-ink-2">The owner creates this computer under Terminals in the admin and gets a one-time setup code. Paste it here once; the computer is approved automatically.</p>
          <label className="label">Setup code<input className="field font-mono" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" spellCheck={false} placeholder="SKY1-…" required /></label>
          <button type="submit" disabled={busy} className="btn btn-primary">{busy ? <BusyLabel>Setting up…</BusyLabel> : 'Set up this computer'}</button>
        </form>
        <button type="button" className="text-xs text-ink-2 underline" onClick={() => setUseEmail((v) => !v)}>{useEmail ? 'Hide email sign-in' : 'Sign in with email instead'}</button>
        {useEmail && <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run(() => signIn(email.trim(), password, { hostname: deviceInfo?.hostname ?? 'Unknown', machineId: deviceInfo?.machineId ?? 'UNKNOWN-DEVICE' })); }}>
          <p className="text-xs text-ink-2">Sign in with this counter's account so every billing computer shares one invoice number series.</p>
          <label className="label">Email<input className="field" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required /></label>
          <label className="label">Password<input className="field" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required /></label>
          <button type="submit" disabled={busy} className="btn btn-primary">{busy ? <BusyLabel>Signing in…</BusyLabel> : 'Sign in'}</button>
        </form>}
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-sm">
            Signed in as <b>{cloudEmail}</b>. {cloud === 'approved' && 'This computer is approved. Invoices are numbered in the cloud and appear on every counter.'}
            {cloud === 'pending' && `This computer (${deviceInfo?.hostname ?? 'unknown'}) is waiting for admin approval.`}
            {cloud === 'revoked' && 'This computer has been blocked by the admin.'}
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => run(async () => undefined)} className="btn">Refresh status</button>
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
