// Settings: safety thresholds, sender details, sandbox controls and compliance tools.
import { useEffect, useState } from 'react';
import api from '../api';
import { useAuth } from '../auth';
import { Banner, Loading, fmtDate, useAction, useLoad } from '../components/ui';

const FAILURES = [
  ['scrape_fail', 'Website cannot be read (error case A)'], ['research_rate_limit', 'Claude research returns 429 twice, then works (case B)'], ['research_down', 'Claude research is down: pause after 3 failed batches (case B)'],
  ['research_exhausted', 'Research finds only 10 people: continue with a partial list (case C)'], ['verify_high_risky', 'Many risky addresses: check again, then pause (case D)'],
  ['instantly_fail_once', 'Instantly upload fails once, then retries (case E)'], ['bounce_spike', 'Bounce spike: auto-pause and quarantine (case F)'], ['linkedin_throttle', 'LinkedIn throttles: back off 24 hours (case G)'],
];

export default function Settings() {
  const { isAdmin } = useAuth();
  const { data, loading, error, reload } = useLoad(() => api.get('/settings').then((r) => r.data.settings), []);
  const [s, setS] = useState(null);
  const [run, busy] = useAction();
  const [comp, setComp] = useState({ suppress: '', erase: '' });
  const supp = useLoad(() => (isAdmin ? api.get('/compliance/suppression').then((r) => r.data.entries) : Promise.resolve([])), [isAdmin]);
  const [eraseResult, setEraseResult] = useState(null);
  useEffect(() => { if (data) setS(data); }, [data]);
  if (loading || !s) return <Loading />;
  if (error) return <Banner level="error">{error}</Banner>;
  const num = (k, label, help, step = 'any') => (
    <label className="field"><span>{label}</span><input type="number" step={step} disabled={!isAdmin} value={s[k]} onChange={(e) => setS({ ...s, [k]: e.target.value === '' ? '' : Number(e.target.value) })} />{help && <span className="help">{help}</span>}</label>
  );
  const save = (keys) => run(() => api.patch('/settings', Object.fromEntries(keys.map((k) => [k, s[k]]))), 'Settings saved.').then(reload);
  const f = s.sandbox_failures || {};
  return (
    <>
      <div className="page-head"><div><h1>Settings</h1><div className="sub">{isAdmin ? 'Safety thresholds from the engine design. Changes apply immediately.' : 'Only administrators can change settings.'}</div></div></div>
      <div className="grid two">
        <div className="card">
          <h2>Deliverability and safety</h2>
          {num('bounce_pause_rate', 'Pause campaign above this bounce rate', 'Fraction, e.g. 0.05 = 5%.')}
          {num('complaint_pause_rate', 'Pause campaign above this spam-complaint rate', 'e.g. 0.001 = 0.1%.')}
          {num('min_sample_sends', 'Minimum emails before rates are judged', null, 1)}
          {num('risky_max_rate', 'Maximum share of risky addresses', 'Above this the list is checked again once, then the campaign pauses.')}
          {num('reply_confidence_threshold', 'Alert the owner for interested replies above this confidence')}
          {isAdmin && <button type="button" className="btn" disabled={busy} onClick={() => save(['bounce_pause_rate', 'complaint_pause_rate', 'min_sample_sends', 'risky_max_rate', 'reply_confidence_threshold'])}>Save</button>}
        </div>
        <div className="card">
          <h2>Inboxes and LinkedIn</h2>
          {num('default_inbox_daily_limit', 'Default emails per inbox per day (L)', null, 1)}
          <div className="row">{num('warmup_week1_limit', 'Week 1 limit', null, 1)}{num('warmup_week2_limit', 'Week 2 limit', null, 1)}</div>
          {num('inbox_buffer_rate', 'Inbox safety buffer', 'e.g. 0.2 = +20%.')}
          <div className="row">{num('linkedin_delay_hours', 'LinkedIn touch after first email (hours)', null, 1)}{num('linkedin_daily_cap', 'LinkedIn requests per campaign per day', null, 1)}</div>
          {isAdmin && <button type="button" className="btn" disabled={busy} onClick={() => save(['default_inbox_daily_limit', 'warmup_week1_limit', 'warmup_week2_limit', 'inbox_buffer_rate', 'linkedin_delay_hours', 'linkedin_daily_cap'])}>Save</button>}
        </div>
        <div className="card">
          <h2>Sender and connection</h2>
          <label className="field"><span>Sender name (signs the emails)</span><input type="text" disabled={!isAdmin} value={s.sender_name} onChange={(e) => setS({ ...s, sender_name: e.target.value })} /></label>
          <label className="field"><span>Sender company</span><input type="text" disabled={!isAdmin} value={s.sender_company || ''} onChange={(e) => setS({ ...s, sender_company: e.target.value })} /></label>
          <label className="field"><span>Public URL of this app</span><input type="url" disabled={!isAdmin} placeholder="https://your-tunnel.example.com" value={s.public_url || ''} onChange={(e) => setS({ ...s, public_url: e.target.value })} /><span className="help">Only needed for live Instantly webhooks.</span></label>
          {num('retention_days', 'Delete raw lead CSV files after (days)', null, 1)}
          {isAdmin && <button type="button" className="btn" disabled={busy} onClick={() => save(['sender_name', 'sender_company', 'public_url', 'retention_days'])}>Save</button>}
        </div>
        <div className="card">
          <h2>Sandbox</h2>
          <p className="small">Simulated date: <strong>{fmtDate(s.sandbox_clock)}</strong>. Sandbox campaigns send one day per press of “Simulate next day”.</p>
          {num('sandbox_auto_advance_seconds', 'Advance one day automatically every (seconds)', '0 = only with the button.', 1)}
          <div className="field"><span className="field-label">Failure injection (to demonstrate recovery)</span>
            {FAILURES.map(([k, label]) => (
              <label key={k} className="check" style={{ display: 'flex', marginBottom: 4 }}>
                <input type="checkbox" disabled={!isAdmin} checked={Boolean(f[k])} onChange={(e) => setS({ ...s, sandbox_failures: { ...f, [k]: e.target.checked ? (k === 'research_rate_limit' ? 2 : true) : undefined } })} />{label}
              </label>
            ))}
          </div>
          {isAdmin && <button type="button" className="btn" disabled={busy} onClick={() => save(['sandbox_auto_advance_seconds', 'sandbox_failures'])}>Save</button>}
        </div>
      </div>
      {isAdmin && (
        <div className="card">
          <h2>Compliance</h2>
          <div className="grid two">
            <div>
              <h3>Suppression list</h3>
              <p className="small muted">Addresses that unsubscribed, complained, hard-bounced or were added by hand are never contacted again in any campaign.</p>
              <div className="row"><label className="field"><span>Email</span><input type="email" value={comp.suppress} onChange={(e) => setComp({ ...comp, suppress: e.target.value })} /></label>
                <button type="button" className="btn" style={{ flex: 0, marginBottom: 14 }} disabled={busy || !comp.suppress} onClick={() => run(() => api.post('/compliance/suppression', { email: comp.suppress }), 'Added to the suppression list.').then(() => { setComp({ ...comp, suppress: '' }); supp.reload(); })}>Add</button></div>
              <div className="table-wrap" style={{ maxHeight: 260, overflowY: 'auto' }}><table><thead><tr><th>Email</th><th>Reason</th><th>Added</th></tr></thead><tbody>
                {(supp.data || []).map((x) => <tr key={x.email_hash}><td className="small">{x.email || <span className="muted mono">hash {x.email_hash.slice(0, 12)}…</span>}</td><td className="small">{x.reason}</td><td className="small nowrap">{fmtDate(x.created_at)}</td></tr>)}
              </tbody></table></div>
            </div>
            <div>
              <h3>Right to erasure (GDPR)</h3>
              <p className="small muted">Deletes every record of a person (leads, copy, replies, audit entries) and keeps only a one-way hash so they are never imported again.</p>
              <div className="row"><label className="field"><span>Email</span><input type="email" value={comp.erase} onChange={(e) => setComp({ ...comp, erase: e.target.value })} /></label>
                <button type="button" className="btn danger" style={{ flex: 0, marginBottom: 14 }} disabled={busy || !comp.erase} onClick={() => run(() => api.post('/compliance/erase', { email: comp.erase })).then((r) => { if (r) { setEraseResult(r.data); setComp({ ...comp, erase: '' }); supp.reload(); } })}>Erase</button></div>
              {eraseResult && <Banner level="ok">Deleted {eraseResult.leadsDeleted} lead record(s) in {eraseResult.campaigns} campaign(s).</Banner>}
              <h3 style={{ marginTop: 14 }}>Retention</h3>
              <button type="button" className="btn secondary" disabled={busy} onClick={() => run(() => api.post('/compliance/retention'), 'Retention job finished.')}>Run retention now</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
