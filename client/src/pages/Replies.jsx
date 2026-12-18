// Replies list and Reply Review & Approval (SDD screen 3.3.3).
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import api from '../api';
import { Banner, Chip, Empty, Loading, Pager, fmtDate, titleCase, useAction, useLoad } from '../components/ui';

const LABELS = ['interested', 'not_interested', 'ooo', 'follow_up_required', 'spam'];

export function RepliesList() {
  const [params, setParams] = useSearchParams();
  const f = { review_status: params.get('review_status') ?? 'pending', label: params.get('label') || '', campaign_id: params.get('campaign_id') || '', page: Number(params.get('page') || 1) };
  const navigate = useNavigate();
  const campaigns = useLoad(() => api.get('/campaigns').then((r) => r.data.campaigns), []);
  const q = Object.entries(f).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join('&');
  const { data, loading, error } = useLoad(() => api.get(`/replies?${q}`).then((r) => r.data), [q]);
  const setF = (patch) => setParams(Object.fromEntries(Object.entries({ ...f, page: 1, ...patch }).filter(([, v]) => v !== '' && v !== undefined).map(([k, v]) => [k, String(v)])));
  return (
    <>
      <div className="page-head"><div><h1>Replies</h1><div className="sub">Inbound replies classified by AI. Interested and unclear replies wait for your review.</div></div></div>
      <div className="card">
        <div className="filters">
          <label className="field"><span className="small">Review</span>
            <select value={f.review_status} onChange={(e) => setF({ review_status: e.target.value })}><option value="">All</option><option value="pending">Needs review</option><option value="approved">Replied</option><option value="closed">Closed</option><option value="auto">Handled automatically</option></select>
          </label>
          <label className="field"><span className="small">Label</span>
            <select value={f.label} onChange={(e) => setF({ label: e.target.value })}><option value="">All</option>{[...LABELS, 'unknown'].map((l) => <option key={l} value={l}>{titleCase(l)}</option>)}</select>
          </label>
          <label className="field"><span className="small">Campaign</span>
            <select value={f.campaign_id} onChange={(e) => setF({ campaign_id: e.target.value })}><option value="">All campaigns</option>{(campaigns.data || []).map((c) => <option key={c.campaign_id} value={c.campaign_id}>{c.name}</option>)}</select>
          </label>
        </div>
        {error && <Banner level="error">{error}</Banner>}
        {loading && !data ? <Loading /> : !data.replies.length ? <Empty>No replies match.</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>From</th><th>Reply</th><th>AI label</th><th className="num">Confidence</th><th>Review</th><th>Received</th></tr></thead>
            <tbody>{data.replies.map((r) => (
              <tr key={r.reply_id} className="clickable" onClick={() => navigate(`/replies/${r.reply_id}`)}>
                <td><Link to={`/replies/${r.reply_id}`} onClick={(e) => e.stopPropagation()}>{r.first_name} {r.last_name}</Link><div className="muted small">{r.company_name} · {r.campaign_name}</div></td>
                <td className="small">{r.preview}{r.unsubscribe && <> <Chip kind="red" value="u" label="Unsubscribed" /></>}</td>
                <td><Chip value={r.final_label || r.label} />{r.final_label && r.final_label !== r.label && <div className="muted small">AI said {titleCase(r.label)}</div>}</td>
                <td className="num">{Math.round(r.confidence * 100)}%</td><td><Chip value={r.review_status} label={r.review_status === 'pending' ? 'Needs review' : undefined} /></td>
                <td className="nowrap small">{fmtDate(r.received_at)}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
        {data && <Pager page={data.page} pageSize={data.page_size} total={data.total} onPage={(p) => setF({ page: p })} />}
      </div>
    </>
  );
}

export function ReplyReview() {
  const { id } = useParams();
  const { data, loading, error, reload } = useLoad(() => api.get(`/replies/${id}`).then((r) => r.data), [id]);
  const [label, setLabel] = useState('');
  const [text, setText] = useState('');
  const [run, busy] = useAction();
  useEffect(() => {
    if (data) { setLabel(data.reply.final_label || (data.reply.label === 'unknown' ? '' : data.reply.label)); setText(data.reply.sent_reply || data.reply.suggested_reply || ''); }
  }, [data]);
  if (loading && !data) return <Loading />;
  if (error) return <Banner level="error">{error}</Banner>;
  const r = data.reply;
  const done = r.review_status === 'approved';
  const valid = label && text.trim().length >= 10;
  return (
    <>
      <div className="page-head">
        <div><h1>Reply from {r.first_name} {r.last_name}</h1><div className="sub">{r.title} at {r.company_name} · <Link to={`/campaigns/${r.campaign_id}`}>{r.campaign_name}</Link></div></div>
        <Link className="btn secondary" to="/replies">Back to replies</Link>
      </div>
      {r.unsubscribe && <Banner level="warning">This prospect asked not to be contacted again. They are on the suppression list and no message can be sent.</Banner>}
      {done && <Banner level="ok">Reply sent {fmtDate(r.reviewed_at)}.</Banner>}
      {r.review_status === 'closed' && <Banner level="info">Closed as not interested.</Banner>}
      <div className="grid two">
        <div className="card">
          <h2>Incoming reply</h2>
          <dl className="kv small"><dt>From</dt><dd>{r.from_email}</dd><dt>Received</dt><dd>{fmtDate(r.received_at)}</dd><dt>Subject</dt><dd>{r.subject || '–'}</dd><dt>Campaign</dt><dd>{r.campaign_name}</dd></dl>
          <div className="pre" style={{ marginTop: 10 }}>{r.raw_text}</div>
          <h3 style={{ marginTop: 16 }}>AI classification</h3>
          <div className="btn-row"><Chip value={r.label} /><span className="chip">{Math.round(r.confidence * 100)}% confidence</span><span className="muted small">{r.classifier === 'llm' ? 'AI model' : 'Built-in rules'}</span></div>
          {r.reason && <p className="small muted" style={{ marginTop: 6 }}>{r.reason}</p>}
          {data.sequence && <><h3 style={{ marginTop: 16 }}>Original email</h3><p className="small"><strong>{data.sequence.subject}</strong><br />{data.sequence.first_line}</p><p className="small muted">Grounded in: “{data.sequence.source_snippet}”</p></>}
          <details style={{ marginTop: 10 }}><summary>Audit trail ({data.audit.length})</summary>{data.audit.map((a, i) => <div key={i} className="small" style={{ marginTop: 8 }}><strong>{titleCase(a.action)}</strong> · {fmtDate(a.created_at)}<div className="pre">{a.response}</div></div>)}</details>
        </div>
        <div className="card">
          <h2>Your decision</h2>
          <label className="field"><span>Label</span>
            <select value={label} disabled={done} onChange={(e) => setLabel(e.target.value)}>
              <option value="" disabled>Choose a label…</option>{LABELS.map((l) => <option key={l} value={l}>{titleCase(l)}</option>)}
            </select><span className="help">Confirm the AI label or change it.</span>
          </label>
          <label className="field"><span>Suggested follow-up</span><textarea style={{ minHeight: 200 }} disabled={done || r.unsubscribe} value={text} onChange={(e) => setText(e.target.value)} /><span className="help">Written by the AI; edit it before sending. Required to send.</span></label>
          <div className="btn-row">
            <button type="button" className="btn" disabled={busy || done || !valid || r.unsubscribe} onClick={() => run(() => api.post(`/replies/${id}/approve`, { label, reply_text: text }), 'Reply sent.').then(reload)}>Approve & Send</button>
            <button type="button" className="btn danger" disabled={busy || done || r.review_status === 'closed'} onClick={() => run(() => api.post(`/replies/${id}/not-interested`), 'Marked as not interested.').then(reload)}>Mark Not Interested</button>
            {!done && label && label !== (r.final_label || r.label) && <button type="button" className="btn secondary" disabled={busy} onClick={() => run(() => api.post(`/replies/${id}/label`, { label }), 'Label saved.').then(reload)}>Save label only</button>}
          </div>
        </div>
      </div>
    </>
  );
}
