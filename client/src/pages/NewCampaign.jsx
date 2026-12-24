// New Campaign (setup & ICP) screen, SDD 3.3.1.
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import api, { errorDetails, errorMessage } from '../api';
import { Banner, Chip, Loading, icpSourceLabel, useToast } from '../components/ui';

export const REGIONS = { 'United Kingdom': 'Europe/London', 'United States': 'America/New_York', Canada: 'America/Toronto', Australia: 'Australia/Sydney', Germany: 'Europe/Berlin', 'United Arab Emirates': 'Asia/Dubai', Pakistan: 'Asia/Karachi', Europe: 'Europe/Amsterdam' };
const SIZES = ['1-10', '11-50', '51-200', '201-1000', '1000+'];
const isUrl = (s) => { try { const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`); return /^https?:$/.test(u.protocol) && (u.hostname.includes('.') || u.hostname === 'localhost'); } catch { return false; } };
const cadenceOk = (s) => { const p = s.split(',').map((x) => x.trim()).filter(Boolean); return p.length >= 2 && p.length <= 4 && p.every((x) => /^\d+$/.test(x) && +x >= 1 && +x <= 30); };
const list = (s) => String(s || '').split(/[,\n]/).map((x) => x.trim()).filter(Boolean);

function emptyIcp(region) {
  return { product: '', industry: '', buyer_roles: '', company_size_buckets: ['11-50'], target_geographies: region, pain_points: ['', '', ''], messaging_angle: '' };
}
function toForm(icp, region) {
  if (!icp) return emptyIcp(region);
  return {
    product: icp.product || '', industry: icp.industry || (icp.target_industries || []).join(', '), buyer_roles: (icp.buyer_roles || []).join(', '),
    company_size_buckets: icp.company_size_buckets && icp.company_size_buckets.length ? icp.company_size_buckets : [icp.company_size_bucket || '11-50'],
    target_geographies: (icp.target_geographies || [region]).join(', '), pain_points: [0, 1, 2].map((i) => (icp.pain_points || [])[i] || ''), messaging_angle: icp.messaging_angle || '',
    category: icp.category, category_label: icp.category_label, seniorities: icp.seniorities, evidence: icp.evidence,
  };
}
function fromForm(f) {
  return {
    product: f.product, industry: f.industry, target_industries: list(f.industry), buyer_roles: list(f.buyer_roles), company_size_bucket: f.company_size_buckets[0],
    company_size_buckets: f.company_size_buckets, target_geographies: list(f.target_geographies), pain_points: f.pain_points.map((p) => p.trim()).filter(Boolean),
    messaging_angle: f.messaging_angle, category: f.category, category_label: f.category_label, seniorities: f.seniorities, evidence: f.evidence,
  };
}

export default function NewCampaign() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();
  const [form, setForm] = useState({ website_input: '', name: '', region: 'United Kingdom', max_leads: 100, auto_start: true, cadence: '3, 4, 7', days_to_send: 10 });
  const [schedule, setSchedule] = useState({ timezone: 'Europe/London', days: [1, 2, 3, 4, 5], from: '09:00', to: '17:00' });
  const [campaign, setCampaign] = useState(null);
  const [icp, setIcp] = useState(null);
  const [analysis, setAnalysis] = useState(null);
  const [templates, setTemplates] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [providers, setProviders] = useState([]);
  const [importResult, setImportResult] = useState(null);

  useEffect(() => { api.get('/providers/status').then((r) => setProviders(r.data.providers)).catch(() => {}); }, []);
  useEffect(() => {
    const id = params.get('id');
    if (!id) return;
    api.get(`/campaigns/${id}`).then((r) => {
      const c = r.data.campaign;
      if (c.status !== 'draft') { navigate(`/campaigns/${c.campaign_id}`, { replace: true }); return; }
      setCampaign(c);
      setForm({ website_input: c.website_input, name: c.name, region: c.region, max_leads: c.max_leads, auto_start: c.auto_start, cadence: c.cadence_config.gaps.join(', '), days_to_send: c.days_to_send });
      setSchedule(c.schedule);
      if (c.icp_definition) { setIcp(toForm(c.icp_definition, c.region)); setAnalysis({ confidence: c.icp_confidence, source: c.icp_source }); }
    }).catch((e) => setError(errorMessage(e)));
  }, [params, navigate]);

  const urlValid = isUrl(form.website_input);
  const formValid = urlValid && Number.isInteger(+form.max_leads) && +form.max_leads >= 1 && +form.max_leads <= 10000 && cadenceOk(form.cadence) && +form.days_to_send >= 1 && +form.days_to_send <= 90;
  const icpValid = icp && list(icp.buyer_roles).length > 0 && icp.industry.trim() && icp.pain_points.some((p) => p.trim());
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const payload = () => ({ ...form, max_leads: Number(form.max_leads), days_to_send: Number(form.days_to_send), schedule });

  async function saveDraft() {
    if (campaign) {
      const r = await api.patch(`/campaigns/${campaign.campaign_id}`, payload());
      setCampaign(r.data.campaign);
      return r.data.campaign;
    }
    const r = await api.post('/campaigns', payload());
    setCampaign(r.data.campaign);
    setParams({ id: r.data.campaign.campaign_id }, { replace: true });
    return r.data.campaign;
  }

  async function analyze() {
    setError(''); setTemplates(null); setBusy('analyze');
    try {
      const c = await saveDraft();
      const r = await api.post(`/campaigns/${c.campaign_id}/analyze`);
      setCampaign(r.data.campaign);
      setIcp(toForm(r.data.campaign.icp_definition, form.region));
      setAnalysis({ confidence: r.data.campaign.icp_confidence, source: r.data.campaign.icp_source, low: r.data.lowConfidence, pages: (r.data.campaign.website_profile || {}).pages });
      if (r.data.lowConfidence) setTemplates(r.data.templates);
    } catch (e) {
      setError(errorMessage(e));
      const d = errorDetails(e);
      if (d && d.templates) { setTemplates(d.templates); if (!icp) setIcp(emptyIcp(form.region)); }
    } finally { setBusy(''); }
  }

  async function launch() {
    setError(''); setBusy('launch');
    try {
      const c = await saveDraft();
      await api.patch(`/campaigns/${c.campaign_id}`, { icp_definition: fromForm(icp) });
      await api.post(`/campaigns/${c.campaign_id}/launch`);
      toast('Campaign launched. Leads are being sourced.');
      navigate(`/campaigns/${c.campaign_id}`);
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(''); }
  }

  async function importCsv(file) {
    if (!file) return;
    setBusy('import'); setError('');
    try {
      const c = await saveDraft();
      const fd = new FormData(); fd.append('file', file);
      const r = await api.post(`/campaigns/${c.campaign_id}/leads/import`, fd);
      setImportResult(r.data);
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(''); }
  }

  const applyTemplate = (key) => {
    const t = (templates || []).find((x) => x.key === key);
    if (t) { setIcp(toForm({ ...t.icp, target_geographies: [form.region] }, form.region)); setAnalysis({ confidence: null, source: 'template' }); }
  };

  const providerLine = useMemo(() => providers.filter((p) => ['research', 'instantly', 'llm'].includes(p.provider)), [providers]);

  return (
    <>
      <div className="page-head">
        <div><h1>New campaign</h1><div className="sub">Enter the website you sell for. The system finds the ideal customers and builds the campaign.</div></div>
      </div>
      {error && <Banner level="error">{error}</Banner>}
      <div className="grid side">
        <div>
          <div className="card">
            <h2>Campaign setup</h2>
            <label className="field"><span>Company website URL</span>
              <input type="url" placeholder="https://www.example.com" value={form.website_input} onChange={set('website_input')} aria-invalid={form.website_input && !urlValid} />
              <span className="help">{form.website_input && !urlValid ? 'Enter a valid web address.' : 'The website of the company you sell for.'}{!form.website_input && <> Try a demo site: <button type="button" className="link-btn" onClick={() => setForm({ ...form, website_input: `${window.location.origin}/demo-sites/brightdesk/` })}>BrightDesk demo</button></>}</span>
            </label>
            <div className="row">
              <label className="field"><span>Campaign name (optional)</span><input type="text" value={form.name} onChange={set('name')} maxLength={120} /></label>
              <label className="field"><span>Target region</span>
                <select value={form.region} onChange={(e) => { setForm({ ...form, region: e.target.value }); setSchedule({ ...schedule, timezone: REGIONS[e.target.value] }); }}>
                  {Object.keys(REGIONS).map((r) => <option key={r}>{r}</option>)}
                </select>
              </label>
            </div>
            <div className="row">
              <label className="field"><span>Max leads</span><input type="number" min="1" max="10000" step="1" value={form.max_leads} onChange={set('max_leads')} /><span className="help">Whole number from 1 to 10,000.</span></label>
              <div className="field"><span className="field-label">Lead source</span>
                <div className="static-field">Claude research</div>
                <span className="help">Claude searches the web and free public sources for this many leads.</span>
              </div>
            </div>
            <div className="row">
              <label className="field"><span>Sending cadence</span><input type="text" value={form.cadence} onChange={set('cadence')} aria-invalid={!cadenceOk(form.cadence)} /><span className="help">{cadenceOk(form.cadence) ? 'Days between follow-ups (2 to 4 numbers).' : 'Enter 2 to 4 comma-separated numbers from 1 to 30, e.g. 3, 4, 7.'}</span></label>
              <label className="field"><span>Days to send</span><input type="number" min="1" max="90" value={form.days_to_send} onChange={set('days_to_send')} /><span className="help">Used to work out how many inboxes are needed.</span></label>
            </div>
            <label className="check" style={{ display: 'flex', marginBottom: 10 }}>
              <input type="checkbox" checked={form.auto_start} onChange={(e) => setForm({ ...form, auto_start: e.target.checked })} />
              Start sending automatically when the emails are written
            </label>
            <details>
              <summary>Sending window ({schedule.timezone}, {schedule.from}–{schedule.to})</summary>
              <ScheduleFields schedule={schedule} onChange={setSchedule} />
            </details>
            <div className="btn-row" style={{ marginTop: 14 }}>
              <button type="button" className="btn amber" disabled={!formValid || busy} onClick={analyze}>{busy === 'analyze' ? <><span className="spinner" /> Analyzing website…</> : 'Analyze Website'}</button>
              {campaign && <span className="muted small">Draft saved.</span>}
            </div>
          </div>

          {icp && (
            <div className="card">
              <div className="page-head" style={{ marginBottom: 8 }}>
                <h2 style={{ margin: 0 }}>Inferred ICP</h2>
                {analysis && analysis.source && <div className="btn-row">
                  <Chip value={analysis.source} kind="blue" label={icpSourceLabel(analysis.source)} />
                  {analysis.confidence !== null && analysis.confidence !== undefined && <Chip kind={analysis.confidence >= 0.5 ? 'green' : 'red'} value="c" label={`Confidence ${Math.round(analysis.confidence * 100)}%`} />}
                </div>}
              </div>
              {analysis && analysis.low && <Banner level="warning">The website gave little to work with, so the ICP may be wrong. Check every field or pick a template below.</Banner>}
              {templates && (
                <label className="field"><span>Start from a suggested ICP</span>
                  <select defaultValue="" onChange={(e) => applyTemplate(e.target.value)}>
                    <option value="" disabled>Choose a business type…</option>
                    {templates.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
                  </select>
                </label>
              )}
              {icp.evidence && icp.evidence.length > 0 && <p className="small muted">Detected from: {icp.evidence.join(', ')}</p>}
              <label className="field"><span>Product / service</span><input type="text" value={icp.product} onChange={(e) => setIcp({ ...icp, product: e.target.value })} maxLength={200} /></label>
              <label className="field"><span>Target industries</span><input type="text" value={icp.industry} onChange={(e) => setIcp({ ...icp, industry: e.target.value })} /><span className="help">Comma separated.</span></label>
              <label className="field"><span>Buyer roles</span><input type="text" value={icp.buyer_roles} onChange={(e) => setIcp({ ...icp, buyer_roles: e.target.value })} /><span className="help">Job titles to search for, comma separated (at least one).</span></label>
              <div className="field"><span className="field-label">Company size (employees)</span>
                <div className="days">{SIZES.map((s) => (
                  <label key={s}><input type="checkbox" checked={icp.company_size_buckets.includes(s)} onChange={(e) => setIcp({ ...icp, company_size_buckets: e.target.checked ? [...icp.company_size_buckets, s] : icp.company_size_buckets.filter((x) => x !== s) })} />{s}</label>
                ))}</div>
              </div>
              <label className="field"><span>Target geographies</span><input type="text" value={icp.target_geographies} onChange={(e) => setIcp({ ...icp, target_geographies: e.target.value })} /></label>
              <div className="field"><span className="field-label">Pain points</span>
                {icp.pain_points.map((p, i) => <input key={i} type="text" style={{ marginBottom: 6 }} aria-label={`Pain point ${i + 1}`} value={p} onChange={(e) => { const pp = [...icp.pain_points]; pp[i] = e.target.value; setIcp({ ...icp, pain_points: pp }); }} />)}
              </div>
              <label className="field"><span>Messaging angle</span><textarea value={icp.messaging_angle} onChange={(e) => setIcp({ ...icp, messaging_angle: e.target.value })} maxLength={400} /></label>
              <div className="btn-row">
                <button type="button" className="btn" disabled={!icpValid || !formValid || busy} onClick={launch}>{busy === 'launch' ? 'Launching…' : 'Launch Campaign'}</button>
                <span className="muted small">{form.auto_start ? 'Launching finds the leads, checks their emails, writes the emails and starts sending. Only emails that pass the grounding check are sent; you can pause at any time.' : 'Launching finds the leads, checks their emails and writes the emails. Nothing is sent until you approve the copy.'}</span>
              </div>
            </div>
          )}
        </div>

        <div>
          <div className="card">
            <h3>Connected providers</h3>
            {!providerLine.length ? <Loading /> : (
              <table><tbody>
                {providerLine.map((p) => (
                  <tr key={p.provider}><td>{p.label}<div className="muted small">{p.purpose}</div></td><td className="nowrap"><Chip value={p.mode} label={p.mode === 'live' ? 'Live' : p.provider === 'llm' ? 'Built-in' : 'Sandbox'} /></td></tr>
                ))}
              </tbody></table>
            )}
            <p className="small muted" style={{ marginTop: 8 }}>Sandbox providers use fictional data. An administrator can connect live accounts on the Providers page.</p>
          </div>
          <div className="card">
            <h3>Import your own leads (optional)</h3>
            <p className="small muted">CSV with at least <span className="mono">first_name</span> and <span className="mono">email</span> columns. Imported leads count towards Max leads and are checked like the others.</p>
            <input type="file" accept=".csv,text/csv" disabled={!formValid || busy} onChange={(e) => importCsv(e.target.files[0])} aria-label="Lead CSV file" />
            {busy === 'import' && <Loading text="Importing…" />}
            {importResult && <Banner level={importResult.errorCount ? 'warning' : 'ok'}>Imported {importResult.inserted} lead(s). {importResult.skippedSuppressed ? `${importResult.skippedSuppressed} on the suppression list skipped. ` : ''}{importResult.errorCount ? `${importResult.errorCount} row(s) rejected, e.g. row ${importResult.errors[0].row}: ${importResult.errors[0].error}.` : ''}</Banner>}
          </div>
          <div className="card small muted">
            <h3 style={{ color: 'var(--ink)' }}>What happens next</h3>
            <ol style={{ margin: 0, paddingLeft: 18 }}>
              <li>Claude research finds the leads on the web.</li><li>Emails are checked for free (format and mail server); only valid ones are kept.</li><li>A personal email sequence is written for each lead.</li>
              <li>{form.auto_start ? 'Emails that pass the grounding check are approved automatically.' : 'You review and approve the copy.'}</li><li>Inboxes are allocated and sending starts.</li><li>Replies are classified and interested ones are sent to you.</li>
            </ol>
            <p style={{ marginTop: 8 }}><Link to="/campaigns">Back to campaigns</Link></p>
          </div>
        </div>
      </div>
    </>
  );
}

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export function ScheduleFields({ schedule, onChange, disabled }) {
  const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : Object.values(REGIONS);
  return (
    <div style={{ marginTop: 10 }}>
      <label className="field"><span>Time zone</span>
        <select value={schedule.timezone} disabled={disabled} onChange={(e) => onChange({ ...schedule, timezone: e.target.value })}>
          {zones.map((z) => <option key={z}>{z}</option>)}
        </select>
      </label>
      <div className="field"><span className="field-label">Sending days</span>
        <div className="days">{DAY_NAMES.map((d, i) => (
          <label key={d}><input type="checkbox" disabled={disabled} checked={schedule.days.includes(i)} onChange={(e) => onChange({ ...schedule, days: e.target.checked ? [...schedule.days, i].sort() : schedule.days.filter((x) => x !== i) })} />{d}</label>
        ))}</div>
      </div>
      <div className="row">
        <label className="field"><span>From</span><input type="time" disabled={disabled} value={schedule.from} onChange={(e) => onChange({ ...schedule, from: e.target.value })} /></label>
        <label className="field"><span>To</span><input type="time" disabled={disabled} value={schedule.to} onChange={(e) => onChange({ ...schedule, to: e.target.value })} /></label>
      </div>
    </div>
  );
}
