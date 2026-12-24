// Campaign tabs: Leads table, Sequence Review & Approval, Schedule, Jobs and Audit trail.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../api';
import { Banner, Chip, Empty, Loading, Modal, Pager, fmtDate, titleCase, useAction, useLoad } from '../components/ui';
import { ScheduleFields } from './NewCampaign';

export function LeadTable({ data, showCampaign }) {
  if (!data.leads.length) return <Empty>No leads match.</Empty>;
  return (
    <div className="table-wrap"><table>
      <thead><tr><th>Name</th><th>Company</th><th>Email</th><th>Verification</th><th>Status</th><th>Reply</th><th className="num">Step</th>{showCampaign && <th>Campaign</th>}</tr></thead>
      <tbody>{data.leads.map((l) => (
        <tr key={l.lead_id}>
          <td><Link to={`/leads/${l.lead_id}`}>{l.first_name} {l.last_name}</Link><div className="muted small">{l.title}</div></td>
          <td>{l.company_name}<div className="muted small">{[l.city, l.country].filter(Boolean).join(', ')} {l.company_size_bucket && `· ${l.company_size_bucket}`}</div></td>
          <td className="small">{l.email || <span className="muted">no email</span>}<div className="muted small">{l.source === 'research' ? 'Claude research' : 'CSV import'}</div></td>
          <td><Chip value={l.verification_status || 'unverified'} kind={l.verification_status ? undefined : ''} label={l.verification_status ? undefined : 'Unverified'} /></td>
          <td><Chip value={l.status} /></td>
          <td><Chip value={l.reply_label} /></td>
          <td className="num">{l.current_step}</td>
          {showCampaign && <td className="small">{l.campaign_name}</td>}
        </tr>
      ))}</tbody>
    </table></div>
  );
}

export function LeadFilters({ f, setF }) {
  return (
    <div className="filters">
      <label className="field"><span className="small">Search</span><input type="text" placeholder="Name, company, email" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value, page: 1 })} /></label>
      <label className="field"><span className="small">Verification</span>
        <select value={f.verification} onChange={(e) => setF({ ...f, verification: e.target.value, page: 1 })}><option value="">All</option><option value="valid">Valid</option><option value="risky">Risky</option><option value="invalid">Invalid</option><option value="unverified">Unverified</option></select>
      </label>
      <label className="field"><span className="small">Status</span>
        <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value, page: 1 })}><option value="">All</option>{['pending', 'uploaded', 'sent', 'replied', 'bounced', 'unsubscribed'].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</select>
      </label>
    </div>
  );
}

const qs = (o) => Object.entries(o).filter(([, v]) => v !== '' && v !== undefined).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');

export function LeadsTab({ campaign }) {
  const [f, setF] = useState({ q: '', verification: '', status: '', page: 1 });
  const { data, loading, error } = useLoad(() => api.get(`/campaigns/${campaign.campaign_id}/leads?${qs({ ...f, page_size: 50 })}`).then((r) => r.data), [campaign.campaign_id, f.q, f.verification, f.status, f.page]);
  return (
    <div className="card">
      <LeadFilters f={f} setF={setF} />
      {error && <Banner level="error">{error}</Banner>}
      {loading && !data ? <Loading /> : data && <><LeadTable data={data} /><Pager page={data.page} pageSize={data.page_size} total={data.total} onPage={(p) => setF({ ...f, page: p })} /></>}
    </div>
  );
}

// Marks the words of the first line that were found in the source fact.
function highlight(text, phrase) {
  if (!phrase) return text;
  const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(phrase.split(' ').filter(Boolean).map(esc).join("[^A-Za-z0-9%$£€']+"), 'i');
  const m = text.match(re);
  if (!m) return text;
  return <>{text.slice(0, m.index)}<mark className="grounded-mark" title="Copied from the source fact">{m[0]}</mark>{text.slice(m.index + m[0].length)}</>;
}

const STAGE_NAMES = { scrape: 'Website scrape', icp: 'ICP inference', fetch: 'Find leads (Claude research)', verify: 'Check emails', copy: 'Write copy', launch: 'Launch in Instantly' };
function summarize(obj, prefix = '') {
  if (!obj || typeof obj !== 'object') return [];
  return Object.entries(obj).flatMap(([k, v]) => {
    const key = `${prefix}${k}`;
    if (Array.isArray(v)) return [`${key}: ${v.length}`];
    if (v && typeof v === 'object') return summarize(v, `${key}.`);
    return [`${key}: ${typeof v === 'number' && !Number.isInteger(v) ? v.toFixed(3) : v}`];
  });
}

function SequenceEditor({ seq, onClose, onSaved }) {
  const [form, setForm] = useState({ subject: seq.subject, first_line: seq.first_line, body: seq.body, followups: seq.followups || [] });
  const [run, busy] = useAction();
  const [warnings, setWarnings] = useState(null);
  const save = (approved) => run(async () => {
    const r = await api.patch(`/sequences/${seq.sequence_id}`, { ...form, approved });
    setWarnings(r.data.warnings);
    if (!r.data.warnings.length) { onSaved(); onClose(); }
    else onSaved();
  }, 'Copy saved.');
  return (
    <Modal title={`Edit email for ${seq.first_name} ${seq.last_name}`} onClose={onClose}>
      {warnings && warnings.length > 0 && <Banner level="warning"><ul>{warnings.map((w) => <li key={w}>{w}</li>)}</ul></Banner>}
      <label className="field"><span>Subject</span><input type="text" value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} /></label>
      <label className="field"><span>First line</span><textarea style={{ minHeight: 60 }} value={form.first_line} onChange={(e) => setForm({ ...form, first_line: e.target.value })} /><span className="help">Must repeat five or more words of a real fact to count as grounded.</span></label>
      <label className="field"><span>Body</span><textarea style={{ minHeight: 220 }} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} /></label>
      {form.followups.map((fu, i) => (
        <label className="field" key={i}><span>Follow-up {i + 1}</span><textarea value={fu} onChange={(e) => { const x = [...form.followups]; x[i] = e.target.value; setForm({ ...form, followups: x }); }} /></label>
      ))}
      <div className="btn-row"><button type="button" className="btn" disabled={busy} onClick={() => save(true)}>Save and approve</button><button type="button" className="btn secondary" disabled={busy} onClick={() => save(false)}>Save as draft</button></div>
    </Modal>
  );
}

export function SequencesTab({ campaign, onChange }) {
  const [filter, setFilter] = useState('');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState(null);
  const [open, setOpen] = useState({});
  const [run, busy] = useAction();
  const q = filter === 'unapproved' ? 'approved=false' : filter === 'ungrounded' ? 'grounded=false' : filter === 'approved' ? 'approved=true' : '';
  const { data, loading, error, reload } = useLoad(() => api.get(`/campaigns/${campaign.campaign_id}/sequences?${q}&page=${page}&page_size=20`).then((r) => r.data), [campaign.campaign_id, filter, page]);
  const refresh = () => { reload(); onChange(); };
  if (loading && !data) return <Loading />;
  if (error) return <Banner level="error">{error}</Banner>;
  if (!data.counts.total) return <div className="card"><Empty>{campaign.status === 'draft' ? 'Sequences are written after launch.' : 'No sequences yet. They appear when the copywriting step finishes.'}</Empty></div>;
  const approve = (body, text) => run(() => api.post(`/campaigns/${campaign.campaign_id}/sequences/approve`, body), text).then(refresh);
  return (
    <>
      <div className="card">
        <div className="page-head" style={{ marginBottom: 6 }}>
          <div><h2 style={{ margin: 0 }}>Sequence review & approval</h2><div className="muted small">{data.counts.total} written · {data.counts.grounded} grounded in a real fact · {data.counts.approved} approved. Only approved sequences are sent.</div></div>
          {data.editable && <div className="btn-row">
            <button type="button" className="btn" disabled={busy || !data.counts.grounded_unapproved} onClick={() => approve({ all_grounded: true }, 'All grounded sequences approved.')}>Approve all grounded ({data.counts.grounded_unapproved})</button>
            <button type="button" className="btn secondary" disabled={busy || !data.counts.approved} onClick={() => approve({ all: true, approved: false }, 'Approvals removed.')}>Unapprove all</button>
          </div>}
        </div>
        {!data.editable && <Banner level="info">{['launching', 'sending', 'completed'].includes(campaign.stage) ? 'Copy is locked because sending has started.' : 'Copy can be edited and approved once all sequences are written (review stage).'}</Banner>}
        <div className="filters" role="group" aria-label="Filter sequences">
          {[['', 'All'], ['unapproved', 'Not approved'], ['approved', 'Approved'], ['ungrounded', 'Neutral opening (not grounded)']].map(([k, l]) => (
            <button key={k} type="button" className={`btn small ${filter === k ? '' : 'secondary'}`} onClick={() => { setFilter(k); setPage(1); }}>{l}</button>
          ))}
        </div>
      </div>
      {data.sequences.map((s) => (
        <article className="seq" key={s.sequence_id}>
          <header>
            <div><strong>{s.first_name} {s.last_name}</strong> <span className="muted">· {s.title} at {s.company_name}</span><div className="small muted">{s.email}</div></div>
            <div className="btn-row">
              {s.grounded ? <Chip kind="green" value="g" label="Grounded" /> : <Chip kind="amber" value="g" label="Neutral opening" />}
              <Chip kind="blue" value="gen" label={s.generator === 'llm' ? `AI · ${s.model}` : 'Built-in writer'} />
              {s.edited && <Chip value="edited" label="Edited" />}
              {s.approved ? <Chip value="approved" /> : <Chip value="pending" label="Not approved" />}
            </div>
          </header>
          <div className="small muted">Subject</div>
          <div style={{ marginBottom: 8 }}><strong>{s.subject}</strong></div>
          <div className="pre">{highlight(s.body, s.grounded ? s.checks && s.checks.first_line && s.checks.first_line.phrase : null)}</div>
          <p className="small muted" style={{ marginTop: 6 }}>
            Source fact: “{s.source_snippet}” {s.source_url && <>(<span className="mono">{s.source_url}</span>)</>}
          </p>
          {open[s.sequence_id] && (s.followups || []).map((f, i) => <div key={i} style={{ marginBottom: 8 }}><div className="small muted">Follow-up {i + 1} (after {campaign.cadence_config.gaps[i]} days)</div><div className="pre">{f}</div></div>)}
          <div className="btn-row">
            <button type="button" className="link-btn" onClick={() => setOpen({ ...open, [s.sequence_id]: !open[s.sequence_id] })}>{open[s.sequence_id] ? 'Hide' : 'Show'} {(s.followups || []).length} follow-ups</button>
            {data.editable && <>
              <button type="button" className="btn small secondary" onClick={() => setEditing(s)}>Edit</button>
              <button type="button" className={`btn small ${s.approved ? 'secondary' : ''}`} disabled={busy} onClick={() => approve({ ids: [s.sequence_id], approved: !s.approved }, s.approved ? 'Approval removed.' : 'Approved.')}>{s.approved ? 'Unapprove' : 'Approve'}</button>
            </>}
          </div>
        </article>
      ))}
      <Pager page={data.page} pageSize={data.page_size} total={data.total} onPage={setPage} />
      {editing && <SequenceEditor seq={editing} onClose={() => setEditing(null)} onSaved={refresh} />}
    </>
  );
}

export function ScheduleTab({ campaign, onChange }) {
  const [schedule, setSchedule] = useState(campaign.schedule);
  const [days, setDays] = useState(campaign.days_to_send);
  const [run, busy] = useAction();
  const plan = useLoad(() => api.get(`/campaigns/${campaign.campaign_id}/allocation`).then((r) => r.data.plan), [campaign.campaign_id, campaign.stage]);
  const editable = ['setup', 'analyzed', 'sourcing', 'verifying', 'writing', 'review'].includes(campaign.stage);
  const p = plan.data;
  return (
    <div className="grid two">
      <div className="card">
        <h2>Sending window</h2>
        {!editable && <Banner level="info">The schedule is fixed once sending has started.</Banner>}
        <ScheduleFields schedule={schedule} onChange={setSchedule} disabled={!editable} />
        <label className="field"><span>Days to send</span><input type="number" min="1" max="90" value={days} disabled={!editable} onChange={(e) => setDays(e.target.value)} /></label>
        <p className="small muted">Cadence: first email, then follow-ups after {campaign.cadence_config.gaps.join(', ')} days.</p>
        <label className="check" style={{ display: 'flex', marginBottom: 10 }}>
          <input type="checkbox" checked={Boolean(campaign.auto_start)} disabled={busy || !['setup', 'analyzed', 'sourcing', 'verifying', 'writing'].includes(campaign.stage)}
            onChange={(e) => run(() => api.patch(`/campaigns/${campaign.campaign_id}`, { auto_start: e.target.checked }), e.target.checked ? 'Sending will start automatically.' : 'Sending will wait for your approval.').then(onChange)} />
          Start sending automatically when the emails are written
        </label>
        {editable && <button type="button" className="btn" disabled={busy || !schedule.days.length} onClick={() => run(() => api.patch(`/campaigns/${campaign.campaign_id}`, { schedule, days_to_send: Number(days) }), 'Schedule saved.').then(() => { onChange(); plan.reload(); })}>Save schedule</button>}
      </div>
      <div className="card">
        <h2>Inbox allocation</h2>
        {plan.loading ? <Loading /> : plan.error ? <Banner level="error">{plan.error}</Banner> : (
          <>
            <p className="small muted">Engine formula: required daily sends = ⌈N ÷ D⌉, required inboxes = ⌈daily ÷ L⌉, plus a {Math.round(p.buffer * 100)}% safety buffer. Older inboxes are used first.</p>
            <dl className="kv small">
              <dt>Approved leads (N)</dt><dd>{p.leads}</dd>
              <dt>Days to send (D)</dt><dd>{p.days}</dd>
              <dt>Per-inbox limit (L)</dt><dd>{p.perInbox} / day</dd>
              <dt>Required daily sends</dt><dd>{p.requiredDaily}</dd>
              <dt>Required inboxes</dt><dd>{p.requiredInboxes} → {p.withBuffer} with buffer</dd>
              <dt>Free inboxes in pool</dt><dd>{p.freeInboxes}</dd>
              <dt>Capacity today</dt><dd>{p.capacityToday} emails{p.estimatedDays ? ` (≈ ${p.estimatedDays} day(s) for first emails)` : ''}</dd>
            </dl>
            {p.shortfall > 0 && <Banner level="warning">{p.shortfall} more inbox(es) would be needed. <Link to="/inboxes">Add inboxes</Link></Banner>}
            {p.chosen.length > 0 && <table style={{ marginTop: 8 }}><thead><tr><th>Inbox</th><th>Stage</th><th className="num">Age</th><th className="num">Limit today</th></tr></thead>
              <tbody>{p.chosen.map((i) => <tr key={i.inbox_id}><td className="small">{i.email_address}</td><td><Chip value={i.warmup_stage} /></td><td className="num">{i.age_days} d</td><td className="num">{i.today_limit}</td></tr>)}</tbody></table>}
          </>
        )}
      </div>
    </div>
  );
}

export function JobsTab({ campaign, onChange }) {
  const { data, loading, reload } = useLoad(() => api.get(`/campaigns/${campaign.campaign_id}/jobs`).then((r) => r.data.jobs), [campaign.campaign_id, campaign.stage]);
  const [run, busy] = useAction();
  if (loading && !data) return <Loading />;
  return (
    <div className="card">
      <h2>Pipeline jobs</h2>
      <p className="small muted">Each stage is an idempotent job with retries and exponential backoff. A failed job can be retried after the cause is fixed.</p>
      {!data.length ? <Empty>No jobs yet.</Empty> : (
        <div className="table-wrap"><table>
          <thead><tr><th>Stage</th><th>Status</th><th className="num">Retries</th><th>External id</th><th>Started</th><th>Finished</th><th>Result / last error</th><th /></tr></thead>
          <tbody>{data.map((j) => (
            <tr key={j.job_id}>
              <td className="nowrap">{STAGE_NAMES[j.stage] || titleCase(j.stage)}</td><td><Chip value={j.status} kind={j.status === 'done' ? 'green' : undefined} /></td><td className="num">{j.retry_count}</td>
              <td className="mono">{j.external_job_id || '–'}</td><td className="nowrap small">{fmtDate(j.started_at)}</td><td className="nowrap small">{fmtDate(j.finished_at)}</td>
              <td className="small" style={{ maxWidth: 360 }}>{j.last_error ? <span style={{ color: 'var(--red)' }}>{j.last_error}</span> : j.result ? <span className="small" style={{ wordBreak: 'break-word' }}>{summarize(j.result).join(' · ')}</span> : '–'}</td>
              <td>{j.status === 'failed' && !['scrape', 'icp'].includes(j.stage) && <button type="button" className="btn small" disabled={busy} onClick={() => run(() => api.post(`/jobs/${j.job_id}/retry`), 'Job queued again.').then(() => { reload(); onChange(); })}>Retry</button>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </div>
  );
}

export function AuditTab({ campaign }) {
  const [page, setPage] = useState(1);
  const [action, setAction] = useState('');
  const [open, setOpen] = useState(null);
  const { data, loading } = useLoad(() => api.get(`/campaigns/${campaign.campaign_id}/audit?page=${page}${action ? `&action=${action}` : ''}`).then((r) => r.data), [campaign.campaign_id, page, action]);
  if (loading && !data) return <Loading />;
  return (
    <div className="card">
      <div className="page-head" style={{ marginBottom: 8 }}>
        <div><h2 style={{ margin: 0 }}>Audit trail</h2><div className="small muted">Every AI prompt and response, guardrail decision and automated action, with its source.</div></div>
        <label className="field" style={{ minWidth: 220, margin: 0 }}><span className="small">Action</span>
          <select value={action} onChange={(e) => { setAction(e.target.value); setPage(1); }}><option value="">All actions</option>{data.actions.map((a) => <option key={a} value={a}>{titleCase(a)}</option>)}</select>
        </label>
      </div>
      {!data.entries.length ? <Empty>No entries.</Empty> : (
        <div className="table-wrap"><table>
          <thead><tr><th>When</th><th>Action</th><th>Entity</th><th>Model</th><th>Response</th></tr></thead>
          <tbody>{data.entries.map((a) => (
            <tr key={a.log_id} className="clickable" onClick={() => setOpen(a)}>
              <td className="nowrap small">{fmtDate(a.created_at)}</td><td>{titleCase(a.action)}{a.actor_name && <div className="muted small">by {a.actor_name}</div>}</td><td className="small">{a.entity_type}</td>
              <td className="small mono">{a.model || '–'}</td><td className="small">{a.response.slice(0, 140)}{a.response.length > 140 ? '…' : ''}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      <Pager page={data.page} pageSize={data.page_size} total={data.total} onPage={setPage} />
      {open && (
        <Modal title={titleCase(open.action)} onClose={() => setOpen(null)}>
          <dl className="kv small"><dt>When</dt><dd>{fmtDate(open.created_at)}</dd><dt>Model</dt><dd>{open.model || '–'}</dd><dt>Source</dt><dd className="mono">{open.source_url || '–'}</dd></dl>
          <h3 style={{ marginTop: 12 }}>Prompt / input</h3><div className="pre">{open.prompt}</div>
          <h3 style={{ marginTop: 12 }}>Response / decision</h3><div className="pre">{open.response}</div>
        </Modal>
      )}
    </div>
  );
}
