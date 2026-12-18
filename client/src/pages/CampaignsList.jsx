import { Link, useNavigate } from 'react-router-dom';
import api from '../api';
import { Chip, Empty, Loading, Banner, fmtDay, titleCase, useLoad } from '../components/ui';

export const STAGE_LABEL = {
  setup: 'Setup', analyzed: 'ICP ready', sourcing: 'Finding leads', verifying: 'Verifying emails', writing: 'Writing copy',
  review: 'Awaiting approval', launching: 'Launching', sending: 'Sending', completed: 'Completed',
};

export default function CampaignsList() {
  const { data, loading, error } = useLoad(() => api.get('/campaigns').then((r) => r.data.campaigns), []);
  const navigate = useNavigate();
  return (
    <>
      <div className="page-head">
        <div><h1>Campaigns</h1><div className="sub">Every outbound campaign and where it is in the pipeline.</div></div>
        <Link className="btn" to="/campaigns/new">New campaign</Link>
      </div>
      {error && <Banner level="error">{error}</Banner>}
      <div className="card">
        {loading ? <Loading /> : !data.length ? <Empty>No campaigns yet. <Link to="/campaigns/new">Create the first one</Link>.</Empty> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Campaign</th><th>Status</th><th>Stage</th><th className="num">Leads</th><th className="num">Emails sent</th><th className="num">Interested</th><th className="num">To review</th><th>Mode</th><th>Created</th></tr></thead>
              <tbody>
                {data.map((c) => (
                  <tr key={c.campaign_id} className="clickable" onClick={() => navigate(`/campaigns/${c.campaign_id}`)}>
                    <td><Link to={`/campaigns/${c.campaign_id}`} onClick={(e) => e.stopPropagation()}>{c.name}</Link><div className="muted small">{c.region} · {c.owner_name}</div></td>
                    <td><Chip value={c.status} /></td>
                    <td>{STAGE_LABEL[c.stage] || titleCase(c.stage)}</td>
                    <td className="num">{c.lead_count} / {c.max_leads}</td>
                    <td className="num">{c.sent}</td>
                    <td className="num">{c.interested}</td>
                    <td className="num">{c.pending_review ? <span className="chip amber">{c.pending_review}</span> : 0}</td>
                    <td><Chip value={c.provider_mode} /></td>
                    <td className="nowrap">{fmtDay(c.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
