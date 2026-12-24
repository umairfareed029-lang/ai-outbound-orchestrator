import { Link, useParams } from 'react-router-dom';
import api from '../api';
import { Banner, Chip, Loading, fmtDate, useLoad } from '../components/ui';

export default function LeadDetail() {
  const { leadId } = useParams();
  const { data, loading, error } = useLoad(() => api.get(`/leads/${leadId}`).then((r) => r.data), [leadId]);
  if (loading) return <Loading />;
  if (error) return <Banner level="error">{error}</Banner>;
  const { lead: l, sequence: s, sends, replies, linkedin } = data;
  return (
    <>
      <div className="page-head">
        <div><h1>{l.first_name} {l.last_name}</h1><div className="sub">{l.title} at {l.company_name} · <Link to={`/campaigns/${l.campaign_id}`}>open campaign</Link></div></div>
        <div className="btn-row"><Chip value={l.status} /><Chip value={l.verification_status || 'unverified'} label={l.verification_status ? undefined : 'Unverified'} />{l.reply_label && <Chip value={l.reply_label} />}</div>
      </div>
      <div className="grid side">
        <div>
          <div className="card">
            <h2>Email sequence</h2>
            {!s ? <p className="muted">No copy has been written for this lead{l.verification_status !== 'valid' ? ' (only valid addresses get copy)' : ''}.</p> : (
              <>
                <div className="btn-row" style={{ marginBottom: 8 }}>{s.grounded ? <Chip kind="green" value="g" label="Grounded first line" /> : <Chip kind="amber" value="g" label="Neutral opening" />}{s.approved ? <Chip value="approved" /> : <Chip value="pending" label="Not approved" />}</div>
                <div className="small muted">Subject</div><p><strong>{s.subject}</strong></p>
                <div className="pre">{s.body}</div>
                <p className="small muted" style={{ marginTop: 6 }}>Source fact: “{s.source_snippet}” {s.source_url && <span className="mono">({s.source_url})</span>}</p>
                {(s.followups || []).map((f, i) => <div key={i} style={{ marginTop: 8 }}><div className="small muted">Follow-up {i + 1}</div><div className="pre">{f}</div></div>)}
              </>
            )}
          </div>
          <div className="card">
            <h2>Activity</h2>
            {!sends.length && !replies.length ? <p className="muted">Nothing sent yet.</p> : (
              <table><thead><tr><th>When</th><th>Event</th><th>Details</th></tr></thead><tbody>
                {[
                  ...sends.map((x) => ({ at: x.sent_at, key: `s${x.send_id}`, row: <><td className="nowrap small">{fmtDate(x.sent_at)}</td><td>Email step {x.step}{x.bounced && <> · <Chip value="bounced" /></>}</td><td className="small">{x.subject} · from {x.inbox}</td></> })),
                  ...replies.map((r) => ({ at: r.received_at, key: `r${r.reply_id}`, row: <><td className="nowrap small">{fmtDate(r.received_at)}</td><td>Reply · <Chip value={r.final_label || r.label} /></td><td className="small"><Link to={`/replies/${r.reply_id}`}>{r.raw_text.slice(0, 100)}</Link></td></> })),
                  ...(linkedin ? [{ at: linkedin.sent_at || linkedin.due_at, key: 'li', row: <><td className="nowrap small">{fmtDate(linkedin.sent_at || linkedin.due_at)}</td><td>LinkedIn · <Chip value={linkedin.status} kind={linkedin.status === 'sent' ? 'green' : undefined} /></td><td className="small">{linkedin.note}{linkedin.last_error && <div style={{ color: 'var(--red)' }}>{linkedin.last_error}</div>}</td></> }] : []),
                ].sort((a, b) => new Date(a.at) - new Date(b.at)).map((e) => <tr key={e.key}>{e.row}</tr>)}
              </tbody></table>
            )}
          </div>
        </div>
        <div>
          <div className="card">
            <h2>Lead data</h2>
            <dl className="kv small">
              <dt>Email</dt><dd>{l.email || '–'}</dd><dt>Verification</dt><dd>{l.verification_status || '–'} {l.verification_result && `(${l.verification_result})`}</dd>
              <dt>Company</dt><dd>{l.company_name}</dd><dt>Website</dt><dd className="mono">{l.company_website || '–'}</dd>
              <dt>Location</dt><dd>{[l.city, l.country].filter(Boolean).join(', ') || '–'}</dd><dt>Industry</dt><dd>{l.industry || '–'}</dd>
              <dt>Company size</dt><dd>{l.company_size_bucket || '–'}</dd><dt>LinkedIn</dt><dd className="mono">{l.person_linkedin || '–'}</dd>
              <dt>Email found</dt><dd>{{ published: 'Published on a page', pattern: 'Company pattern seen on the web', guessed: 'Guessed pattern' }[l.email_confidence] || 'Imported'}</dd>
              <dt>Source</dt><dd>{l.source === 'research' ? 'Claude research' : 'CSV import'}</dd><dt>Found on</dt><dd className="mono">{l.search_link || '–'}</dd><dt>Added</dt><dd>{fmtDate(l.added_at)}</dd><dt>Notes</dt><dd>{l.notes || '–'}</dd>
            </dl>
          </div>
          <div className="card">
            <h2>Research snippets</h2>
            {!(l.research || []).length ? <p className="muted">No facts available.</p> : <ul style={{ paddingLeft: 18, margin: 0 }}>{l.research.map((r, i) => <li key={i} className="small" style={{ marginBottom: 6 }}>{r.text}<div className="muted mono">{r.source_url}</div></li>)}</ul>}
          </div>
        </div>
      </div>
    </>
  );
}
