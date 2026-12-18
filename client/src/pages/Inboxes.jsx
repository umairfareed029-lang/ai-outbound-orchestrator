// Inboxes & Warmup (SDD screen inventory): the sending inbox pool and each inbox's warmup state.
import { useState } from 'react';
import api from '../api';
import { useAuth } from '../auth';
import { Banner, Chip, Empty, Loading, Modal, fmtDate, useAction, useLoad } from '../components/ui';

export default function Inboxes() {
  const { isAdmin } = useAuth();
  const { data, loading, error, reload } = useLoad(() => api.get('/inboxes').then((r) => r.data), []);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ emails: '', daily_limit: '', age_days: 0 });
  const [run, busy] = useAction();
  if (loading && !data) return <Loading />;
  if (error) return <Banner level="error">{error}</Banner>;
  const add = () => run(async () => {
    const r = await api.post('/inboxes', { emails: form.emails, daily_limit: form.daily_limit || data.defaults.daily_limit, age_days: Number(form.age_days) || 0 });
    setAdding(false); setForm({ emails: '', daily_limit: '', age_days: 0 });
    return r;
  }, 'Inboxes added.').then(reload);
  return (
    <>
      <div className="page-head">
        <div><h1>Inboxes & warmup</h1><div className="sub">Sending mailboxes. New inboxes send at most {data.defaults.week1}/day in week 1 and {data.defaults.week2}/day in week 2, then their full limit.</div></div>
        {isAdmin && <button type="button" className="btn" onClick={() => setAdding(true)}>Add inboxes</button>}
      </div>
      <Banner level="info">{data.mode === 'sandbox' ? `Sandbox mode: the simulated date is ${fmtDate(data.clock)}. In live mode these addresses must exist as sending accounts in your Instantly workspace.` : 'Live mode: these addresses must be connected sending accounts in your Instantly workspace.'}</Banner>
      <div className="card">
        {!data.inboxes.length ? <Empty>No inboxes yet.{isAdmin ? ' Add the mailboxes you send from.' : ' Ask an administrator to add sending inboxes.'}</Empty> : (<>
          <div className="table-wrap"><table>
            <thead><tr><th>Inbox</th><th>Stage</th><th>State</th><th className="num">Age</th><th className="num">Today</th><th className="num">Daily limit</th><th className="num" title="Worked out from the last 7 days of sends">Reputation</th><th className="num">Sent / bounced</th><th>Campaign</th>{isAdmin && <th />}</tr></thead>
            <tbody>{data.inboxes.map((i) => (
              <tr key={i.inbox_id}>
                <td>{i.email_address}<div className="muted small">{i.provider}</div>{i.quarantine_reason && <div className="small" style={{ color: 'var(--red)' }}>{i.quarantine_reason}</div>}</td>
                <td><Chip value={i.warmup_stage} /></td><td><Chip value={i.state} /></td><td className="num nowrap">{i.age_days} d</td>
                <td className="num">{i.sent_today} / {i.today_limit}</td><td className="num">{i.daily_limit}</td><td className="num">{Math.round(i.reputation * 100)}%</td>
                <td className="num">{i.total_sends} / {i.total_bounces}</td><td className="small">{i.campaign_name || <span className="muted">free</span>}</td>
                {isAdmin && <td className="nowrap">
                  {i.state === 'active' ? <button type="button" className="btn small secondary" disabled={busy} onClick={() => run(() => api.patch(`/inboxes/${i.inbox_id}`, { action: 'pause' }), 'Inbox paused.').then(reload)}>Pause</button>
                    : <button type="button" className="btn small" disabled={busy} onClick={() => run(() => api.patch(`/inboxes/${i.inbox_id}`, { action: 'resume' }), i.warmup_stage === 'paused' ? 'Inbox resumed; it warms up again.' : 'Inbox resumed.').then(reload)}>Resume</button>}{' '}
                  <button type="button" className="btn small danger" disabled={busy} onClick={() => run(() => api.delete(`/inboxes/${i.inbox_id}`), 'Inbox removed.').then(reload)}>Remove</button>
                </td>}
              </tr>
            ))}</tbody>
          </table></div>
          <p className="muted small" style={{ marginTop: 8 }}>Reputation is worked out from the last 7 days of sends: bounces lower it a little, spam complaints a lot. Sent / bounced counts all time.</p>
        </>)}
      </div>
      {adding && (
        <Modal title="Add sending inboxes" onClose={() => setAdding(false)}>
          <label className="field"><span>Email addresses</span><textarea value={form.emails} onChange={(e) => setForm({ ...form, emails: e.target.value })} placeholder={'sales@yourdomain.com\nhello@yourdomain.com'} /><span className="help">One per line (up to 200).</span></label>
          <div className="row">
            <label className="field"><span>Daily limit</span><input type="number" min="1" max="200" placeholder={String(data.defaults.daily_limit)} value={form.daily_limit} onChange={(e) => setForm({ ...form, daily_limit: e.target.value })} /></label>
            <label className="field"><span>Inbox age (days)</span><input type="number" min="0" max="3650" value={form.age_days} onChange={(e) => setForm({ ...form, age_days: e.target.value })} /><span className="help">0 for a brand-new inbox. 14+ days skips warmup.</span></label>
          </div>
          <button type="button" className="btn" disabled={busy || !form.emails.trim()} onClick={add}>Add</button>
        </Modal>
      )}
    </>
  );
}
