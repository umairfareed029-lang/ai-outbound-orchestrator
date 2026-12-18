// Campaign dashboard (SDD 3.3.2) with tabs for leads, sequence review, schedule, jobs and audit trail.
import { useEffect, useState } from 'react';
import { Link, NavLink, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import api, { tokenStore } from '../api';
import BarChart from '../components/BarChart';
import { Banner, Chip, Loading, Modal, Stat, fmtDate, pct, icpSourceLabel, titleCase, useAction, useLoad } from '../components/ui';
import { STAGE_LABEL } from './CampaignsList';
import { AuditTab, JobsTab, LeadsTab, ScheduleTab, SequencesTab } from './CampaignTabs';

const STEPS = ['analyzed', 'sourcing', 'verifying', 'writing', 'review', 'launching', 'sending', 'completed'];
const BUSY_STAGES = ['sourcing', 'verifying', 'writing', 'launching'];

function Progress({ stage }) {
  const idx = STEPS.indexOf(stage);
  return (
    <div className="steps" aria-label={`Pipeline stage: ${STAGE_LABEL[stage] || stage}`}>
      {STEPS.map((s, i) => <div key={s} className={`step ${i < idx || stage === 'completed' ? 'done' : ''} ${i === idx ? 'current' : ''}`}>{STAGE_LABEL[s]}</div>)}
    </div>
  );
}

async function download(url, filename) {
  const r = await api.get(url, { responseType: 'blob', headers: { Authorization: `Bearer ${tokenStore.get()}` } });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(r.data);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

export default function CampaignView() {
  const { id } = useParams();
  const navigate = useNavigate();
  const dash = useLoad(() => api.get(`/campaigns/${id}/dashboard`).then((r) => r.data), [id]);
  const [run, busy] = useAction();
  const [confirm, setConfirm] = useState(null);
  const c = dash.data && dash.data.campaign;

  // refresh while the pipeline is working
  useEffect(() => {
    if (!c || !(BUSY_STAGES.includes(c.stage) && c.status === 'running')) return undefined;
    const t = setInterval(dash.reload, 2500);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c && c.stage, c && c.status]);

  if (dash.loading && !dash.data) return <Loading />;
  if (dash.error) return <Banner level="error">{dash.error} <Link to="/campaigns">Back to campaigns</Link></Banner>;

  const act = (fn, ok) => run(fn, ok).then(() => dash.reload());
  const tab = (to, label) => <NavLink to={to} end>{label}</NavLink>;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="btn-row"><h1>{c.name}</h1><Chip value={c.status} /><Chip value={c.provider_mode} label={c.provider_mode === 'sandbox' ? 'Sandbox' : 'Live'} /></div>
          <div className="sub"><a href={c.website_input} target="_blank" rel="noreferrer">{c.website_input}</a> · {c.region} · up to {c.max_leads} leads</div>
        </div>
        <div className="btn-row">
          {c.status === 'draft' && <Link className="btn" to={`/campaigns/new?id=${c.campaign_id}`}>Continue setup</Link>}
          {c.stage === 'review' && c.status === 'running' && <button type="button" className="btn" disabled={busy} onClick={() => act(() => api.post(`/campaigns/${id}/start-sending`), 'Sending is being launched.')}>Start sending</button>}
          {c.provider_mode === 'sandbox' && c.stage === 'sending' && c.status === 'running' && (
            <button type="button" className="btn amber" disabled={busy} title="Moves the sandbox clock forward one day" onClick={() => act(() => api.post('/sandbox/advance-day', { days: 1 }), 'Simulated one sending day.')}>Simulate next day</button>
          )}
          {c.status === 'running' && <button type="button" className="btn secondary" disabled={busy} onClick={() => setConfirm('pause')}>Pause</button>}
          {c.status === 'paused' && <button type="button" className="btn" disabled={busy} onClick={() => act(() => api.post(`/campaigns/${id}/resume`), 'Campaign resumed.')}>Resume</button>}
          {c.lead_count > 0 && <button type="button" className="btn secondary" onClick={() => run(() => download(`/campaigns/${id}/leads/export.csv`, `${c.name}.csv`))}>Export CSV</button>}
          <button type="button" className="btn danger" onClick={() => setConfirm('delete')}>Delete</button>
        </div>
      </div>
      {c.status !== 'draft' && <Progress stage={c.stage} />}
      <nav className="tabs" aria-label="Campaign sections">
        {tab(`/campaigns/${id}`, 'Overview')}{tab(`/campaigns/${id}/leads`, 'Leads')}{tab(`/campaigns/${id}/sequences`, 'Sequences')}{tab(`/campaigns/${id}/schedule`, 'Schedule')}{tab(`/campaigns/${id}/jobs`, 'Jobs')}{tab(`/campaigns/${id}/audit`, 'Audit trail')}
      </nav>
      <Routes>
        <Route index element={<Overview data={dash.data} />} />
        <Route path="leads" element={<LeadsTab campaign={c} />} />
        <Route path="sequences" element={<SequencesTab campaign={c} onChange={dash.reload} />} />
        <Route path="schedule" element={<ScheduleTab campaign={c} onChange={dash.reload} />} />
        <Route path="jobs" element={<JobsTab campaign={c} onChange={dash.reload} />} />
        <Route path="audit" element={<AuditTab campaign={c} />} />
      </Routes>
      {confirm === 'pause' && (
        <Modal title="Pause campaign" onClose={() => setConfirm(null)}>
          <p>No more emails or LinkedIn touches will go out until you resume. Pipeline jobs wait too.</p>
          <div className="btn-row"><button type="button" className="btn" onClick={() => { setConfirm(null); act(() => api.post(`/campaigns/${id}/pause`, { reason: 'Paused by the operator.' }), 'Campaign paused.'); }}>Pause campaign</button><button type="button" className="btn secondary" onClick={() => setConfirm(null)}>Cancel</button></div>
        </Modal>
      )}
      {confirm === 'delete' && (
        <Modal title="Delete campaign" onClose={() => setConfirm(null)}>
          <p>This permanently deletes the campaign with its {c.lead_count} leads, generated copy, replies and audit trail. Allocated inboxes return to the pool.</p>
          <div className="btn-row"><button type="button" className="btn danger" onClick={() => run(() => api.delete(`/campaigns/${id}`), 'Campaign deleted.').then((r) => r && navigate('/campaigns'))}>Delete permanently</button><button type="button" className="btn secondary" onClick={() => setConfirm(null)}>Cancel</button></div>
        </Modal>
      )}
    </>
  );
}

function Overview({ data }) {
  const { campaign: c, metrics: m, banner, inboxes, interested } = data;
  const icp = c.icp_definition;
  return (
    <>
      {c.status !== 'draft' && (
        <Banner level={banner.level === 'ok' ? 'ok' : banner.level}>
          {banner.messages.length === 1 ? banner.messages[0] : <ul>{banner.messages.map((x) => <li key={x}>{x}</li>)}</ul>}
        </Banner>
      )}
      {c.status === 'running' && BUSY_STAGES.includes(c.stage) && <Banner level="info"><span className="spinner" /> {STAGE_LABEL[c.stage]}… this page refreshes by itself.</Banner>}
      {c.stage === 'review' && c.status === 'running' && <Banner level="warning">The emails are written. <Link to={`/campaigns/${c.campaign_id}/sequences`}>Review and approve the sequences</Link>, then press <strong>Start sending</strong>.</Banner>}
      <div className="stats">
        <Stat label="Verified leads" value={m.leads.valid} hint={`${pct(m.leads.verifiedPct, 0)} of ${m.leads.valid + m.leads.risky + m.leads.invalid} checked`} />
        <Stat label="Emails sent" value={m.emails.sent} hint={`${m.emails.contacted} leads contacted`} />
        <Stat label="Reply rate" value={pct(m.replies.replyRate)} hint={`${m.replies.replied_leads} leads replied`} />
        <Stat label="Interested" value={m.replies.interested} hint={`${m.replies.pending_review} waiting for review`} />
        <Stat label="Bounce rate" value={pct(m.emails.bounceRate)} hint={`${m.emails.bounced} bounced`} />
      </div>
      <div className="grid side">
        <div>
          <div className="card"><h2>Emails sent per day</h2><BarChart data={m.daily} /></div>
          <div className="card">
            <h2>Inbox health</h2>
            {!inboxes.length ? <p className="muted">Inboxes are allocated when sending starts.</p> : (
              <div className="table-wrap"><table>
                <thead><tr><th>Inbox</th><th>Stage</th><th className="num">Today</th><th className="num">Age</th><th className="num" title="Worked out from the last 7 days of sends">Reputation</th><th className="num">Sent / bounced</th></tr></thead>
                <tbody>{inboxes.map((i) => (
                  <tr key={i.inbox_id}><td>{i.email_address}{i.quarantine_reason && <div className="small" style={{ color: 'var(--red)' }}>{i.quarantine_reason}</div>}</td><td><Chip value={i.warmup_stage} /></td>
                    <td className="num">{i.sent_today} / {i.today_limit}</td><td className="num nowrap">{i.age_days} d</td><td className="num">{Math.round(i.reputation * 100)}%</td><td className="num">{i.campaign_sends} / {i.campaign_bounces}</td></tr>
                ))}</tbody>
              </table></div>
            )}
          </div>
        </div>
        <div>
          <div className="card">
            <h2>Recent interested replies</h2>
            {!interested.length ? <p className="muted">None yet.</p> : interested.map((r) => (
              <div key={r.reply_id} style={{ borderBottom: '1px solid var(--line)', padding: '8px 0' }}>
                <Link to={`/replies/${r.reply_id}`}><strong>{r.first_name} {r.last_name}</strong></Link> <span className="muted small">{r.company_name}</span>
                <div className="small">{r.raw_text.slice(0, 120)}{r.raw_text.length > 120 ? '…' : ''}</div>
                <div className="small muted">{fmtDate(r.received_at)} · <Chip value={r.review_status} /></div>
              </div>
            ))}
            <p style={{ marginTop: 10 }}><Link className="btn secondary small" to={`/replies?campaign_id=${c.campaign_id}`}>View all replies</Link></p>
          </div>
          <div className="card">
            <h2>Pipeline numbers</h2>
            <dl className="kv small">
              <dt>Leads found</dt><dd>{m.leads.total}</dd>
              <dt>Valid / risky / invalid</dt><dd>{m.leads.valid} / {m.leads.risky} / {m.leads.invalid}</dd>
              <dt>Sequences written</dt><dd>{m.sequences.total} ({m.sequences.grounded} grounded)</dd>
              <dt>Approved</dt><dd>{m.sequences.approved}</dd>
              <dt>Uploaded for sending</dt><dd>{m.leads.uploaded}</dd>
              <dt>LinkedIn touches</dt><dd>{m.linkedin.sent} sent, {m.linkedin.queued} queued</dd>
              <dt>Unsubscribed</dt><dd>{m.leads.unsubscribed}</dd>
              <dt>Replies by label</dt><dd>{m.replies.byLabel.length ? m.replies.byLabel.map((x) => `${titleCase(x.label)} ${x.n}`).join(', ') : '–'}</dd>
            </dl>
          </div>
          {icp && (
            <div className="card">
              <h2>Ideal customer profile</h2>
              <dl className="kv small">
                <dt>Product</dt><dd>{icp.product}</dd>
                <dt>Industries</dt><dd>{icp.industry}</dd>
                <dt>Buyer roles</dt><dd>{(icp.buyer_roles || []).join(', ')}</dd>
                <dt>Company size</dt><dd>{(icp.company_size_buckets || []).join(', ')}</dd>
                <dt>Pain points</dt><dd><ul style={{ margin: 0, paddingLeft: 16 }}>{(icp.pain_points || []).map((p) => <li key={p}>{p}</li>)}</ul></dd>
                <dt>Source</dt><dd>{icpSourceLabel(c.icp_source)} {c.icp_confidence !== null && `(confidence ${Math.round(c.icp_confidence * 100)}%)`}</dd>
              </dl>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
