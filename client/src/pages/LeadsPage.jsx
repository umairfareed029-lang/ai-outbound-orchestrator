import { useState } from 'react';
import api from '../api';
import { Banner, Loading, Pager, useLoad } from '../components/ui';
import { LeadFilters, LeadTable } from './CampaignTabs';

const qs = (o) => Object.entries(o).filter(([, v]) => v !== '' && v !== undefined).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');

export default function LeadsPage() {
  const [f, setF] = useState({ q: '', verification: '', status: '', campaign_id: '', page: 1 });
  const campaigns = useLoad(() => api.get('/campaigns').then((r) => r.data.campaigns), []);
  const { data, loading, error } = useLoad(() => api.get(`/leads?${qs({ ...f, page_size: 50 })}`).then((r) => r.data), [f.q, f.verification, f.status, f.campaign_id, f.page]);
  return (
    <>
      <div className="page-head"><div><h1>Leads</h1><div className="sub">All prospects across your campaigns with their verification and pipeline status.</div></div></div>
      <div className="card">
        <div className="filters">
          <label className="field"><span className="small">Campaign</span>
            <select value={f.campaign_id} onChange={(e) => setF({ ...f, campaign_id: e.target.value, page: 1 })}>
              <option value="">All campaigns</option>{(campaigns.data || []).map((c) => <option key={c.campaign_id} value={c.campaign_id}>{c.name}</option>)}
            </select>
          </label>
        </div>
        <LeadFilters f={f} setF={setF} />
        {error && <Banner level="error">{error}</Banner>}
        {loading && !data ? <Loading /> : data && <><LeadTable data={data} showCampaign /><Pager page={data.page} pageSize={data.page_size} total={data.total} onPage={(p) => setF({ ...f, page: p })} /></>}
      </div>
    </>
  );
}
