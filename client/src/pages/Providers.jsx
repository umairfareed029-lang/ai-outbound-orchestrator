// Providers & API keys (administrator). Each provider stays in sandbox mode until a key is saved.
import { useState } from 'react';
import api from '../api';
import { Banner, Chip, Loading, Modal, fmtDate, useAction, useLoad } from '../components/ui';

function ProviderForm({ p, onClose, onSaved }) {
  const [mode, setMode] = useState(p.mode === 'live' ? 'live' : 'live');
  const [secret, setSecret] = useState('');
  const [cfg, setCfg] = useState(p.config || {});
  const [result, setResult] = useState(null);
  const [run, busy] = useAction();
  const save = (m) => run(async () => {
    const r = await api.post('/providers/connect', { provider: p.provider, mode: m, secret: secret || undefined, config: cfg });
    setResult(r.data.test);
    onSaved();
    if (m === 'sandbox' || (r.data.test && r.data.test.ok)) onClose();
  }, m === 'sandbox' ? 'Switched to sandbox.' : 'Saved.');
  const field = (k, label, type = 'text', help) => (
    <label className="field"><span>{label}</span><input type={type} value={cfg[k] ?? ''} onChange={(e) => setCfg({ ...cfg, [k]: type === 'number' ? Number(e.target.value) : e.target.value })} />{help && <span className="help">{help}</span>}</label>
  );
  return (
    <Modal title={`Connect ${p.label}`} onClose={onClose}>
      <p className="muted small">{p.purpose}</p>
      {result && !result.ok && <Banner level="error">Test failed: {result.detail}</Banner>}
      {p.provider === 'llm' && (
        <>
          <label className="field"><span>Type</span>
            <select value={cfg.kind || 'openai'} onChange={(e) => {
              const kind = e.target.value;
              const defaults = { openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' }, anthropic: { baseUrl: 'https://api.anthropic.com/v1', model: 'claude-haiku-5-5' }, openai_compatible: { baseUrl: 'http://localhost:11434/v1', model: 'llama3.1' } }[kind];
              setCfg({ ...cfg, kind, ...defaults });
            }}>
              <option value="openai">OpenAI</option><option value="anthropic">Anthropic (Claude)</option><option value="openai_compatible">OpenAI-compatible (e.g. local Ollama)</option>
            </select>
          </label>
          {field('baseUrl', 'Base URL')}{field('model', 'Model')}
        </>
      )}
      {p.provider === 'smtp' && <>{field('host', 'SMTP host')}{field('port', 'Port', 'number')}{field('user', 'Username')}{field('from', 'From address')}<label className="check"><input type="checkbox" checked={Boolean(cfg.secure)} onChange={(e) => setCfg({ ...cfg, secure: e.target.checked })} /> Use TLS (port 465)</label></>}
      {p.provider === 'research' && (
        <>
          {field('model', 'Model', 'text', 'A Claude model that supports web search, for example claude-sonnet-5-5.')}
          <div className="row">{field('leadsPerBatch', 'Leads per batch', 'number')}{field('searchesPerBatch', 'Web searches per batch', 'number', 'USD 10 per 1,000 searches plus model tokens.')}</div>
          {field('baseUrl', 'API base URL', 'text', 'Leave as is unless Anthropic tells you otherwise.')}
        </>
      )}
      {p.provider === 'instantly' && field('baseUrl', 'API base URL', 'text', 'Leave as is unless the provider tells you otherwise.')}
      <label className="field"><span>{p.secretLabel}</span><input type={['linkedin', 'slack'].includes(p.provider) ? 'url' : 'password'} autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={p.has_secret ? `Saved (${p.secret_hint}). Leave empty to keep it.` : ''} />
        <span className="help">Stored encrypted (AES-256-GCM). It is never shown again.</span></label>
      <div className="btn-row">
        <button type="button" className="btn" disabled={busy} onClick={() => save('live')}>{busy ? 'Testing…' : 'Save, go live and test'}</button>
        {p.mode === 'live' && <button type="button" className="btn secondary" disabled={busy} onClick={() => save('sandbox')}>Switch back to sandbox</button>}
      </div>
    </Modal>
  );
}

export default function Providers() {
  const { data, loading, error, reload } = useLoad(() => api.get('/providers').then((r) => r.data), []);
  const [editing, setEditing] = useState(null);
  const [run, busy] = useAction();
  const [tests, setTests] = useState({});
  if (loading && !data) return <Loading />;
  if (error) return <Banner level="error">{error}</Banner>;
  const test = (name) => run(async () => { const r = await api.post(`/providers/${name}/test`); setTests({ ...tests, [name]: r.data.test }); reload(); });
  const hookUrl = `${data.webhook.public_url || window.location.origin}${data.webhook.path}`;
  return (
    <>
      <div className="page-head"><div><h1>Providers & API keys</h1><div className="sub">Connect live accounts. Until then each provider runs in sandbox mode with fictional data, so the whole system can be used safely.</div></div></div>
      <div className="card">
        <div className="table-wrap"><table>
          <thead><tr><th>Provider</th><th>Mode</th><th>Status</th><th>Credential</th><th>Last test</th><th /></tr></thead>
          <tbody>{data.providers.map((p) => (
            <tr key={p.provider}>
              <td><strong>{p.label}</strong><div className="muted small">{p.purpose}</div>{p.provider === 'llm' && p.mode === 'live' && <div className="small mono">{p.config.kind} · {p.config.model}</div>}</td>
              <td><Chip value={p.mode} label={p.mode === 'live' ? 'Live' : p.provider === 'llm' ? 'Built-in rules' : 'Sandbox'} /></td>
              <td><Chip value={p.status} />{p.last_error && <div className="small" style={{ color: 'var(--red)', maxWidth: 260 }}>{p.last_error}</div>}{tests[p.provider] && <div className="small">{tests[p.provider].detail}</div>}</td>
              <td className="mono small">{p.secret_hint || '–'}</td>
              <td className="small nowrap">{fmtDate(p.last_tested_at)}</td>
              <td className="nowrap"><button type="button" className="btn small" onClick={() => setEditing(p)}>{p.mode === 'live' ? 'Edit' : 'Connect'}</button> <button type="button" className="btn small secondary" disabled={busy} onClick={() => test(p.provider)}>Test</button></td>
            </tr>
          ))}</tbody>
        </table></div>
      </div>
      <div className="card">
        <h2>Instantly webhook</h2>
        <p className="small">Live replies, bounces and sends arrive from Instantly at this address. Instantly must be able to reach it, so on a laptop expose the app with a tunnel (for example Cloudflare Tunnel) and set the public URL in Settings; the webhook is then registered automatically when a live campaign launches.</p>
        <div className="pre mono">{hookUrl}{'\n'}Header  X-AIOBO-Token: {data.webhook.token}</div>
      </div>
      {editing && <ProviderForm p={editing} onClose={() => setEditing(null)} onSaved={reload} />}
    </>
  );
}
