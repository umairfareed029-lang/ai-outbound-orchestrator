'use strict';
// Performance measurements in sandbox mode on the embedded database (the default set-up).
// Writes evidence/performance.json. Usage: node scripts/measure.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { once } = require('events');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'aiobo-measure-'));
Object.assign(process.env, { QUIET: '1', LOGIN_RATE_LIMIT: '100000' });
const ROOT = path.resolve(__dirname, '..');

const pct = (arr, p) => { const s = [...arr].sort((a, b) => a - b); return +s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)].toFixed(1); };
const stats = (arr) => ({ n: arr.length, p50: pct(arr, 50), p95: pct(arr, 95), max: +Math.max(...arr).toFixed(1) });

async function main() {
  const dbm = require('../server/db');
  const t0 = performance.now();
  await dbm.init();
  const startupMs = performance.now() - t0;
  const db = dbm.db();
  const jobs = require('../server/services/jobQueue');
  const { createApp } = require('../server/app');
  const server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, { token, body, headers = {} } = {}) => {
    const t = performance.now();
    const res = await fetch(`${base}/api/v1${url}`, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    const json = await res.json().catch(() => null);
    return { status: res.status, body: json, ms: performance.now() - t };
  };
  const admin = (await call('POST', '/setup', { body: { name: 'Admin', email: 'admin@measure.local', password: 'Admin1234' } })).body.token;
  const emails = Array.from({ length: 40 }, (_, i) => `m${i}@seller.example`).join('\n');
  await call('POST', '/inboxes', { token: admin, body: { emails, daily_limit: 50, age_days: 60 } });
  const stage = async (id) => (await db.one('SELECT stage FROM campaigns WHERE campaign_id = $1', [id])).stage;

  const pipeline = [];
  let bigId = null;
  for (const n of [100, 500, 1000]) {
    const body = { website_input: `${base}/demo-sites/brightdesk/`, region: 'United Kingdom', max_leads: n, lead_source: 'apollo', cadence: '3, 4, 7', days_to_send: 10, schedule: { timezone: 'Europe/London', days: [0, 1, 2, 3, 4, 5, 6], from: '09:00', to: '17:00' } };
    const id = (await call('POST', '/campaigns', { token: admin, body })).body.campaign.campaign_id;
    const a = await call('POST', `/campaigns/${id}/analyze`, { token: admin });
    // relax the risky rule for timing runs so a random sandbox mix never pauses a measurement
    await call('PATCH', '/settings', { token: admin, body: { risky_max_rate: 0.9 } });
    const tl = performance.now();
    await call('POST', `/campaigns/${id}/launch`, { token: admin });
    await jobs.drain({ timeoutMs: 600000, until: async () => (await stage(id)) === 'review' });
    const toReview = performance.now() - tl;
    const js = await db.query(`SELECT stage, extract(epoch from (finished_at - started_at)) * 1000 AS ms FROM jobs WHERE campaign_id = $1 AND stage IN ('fetch','verify','copy')`, [id]);
    await call('POST', `/campaigns/${id}/sequences/approve`, { token: admin, body: { all_grounded: true } });
    const ts = performance.now();
    await call('POST', `/campaigns/${id}/start-sending`, { token: admin });
    await jobs.drain({ timeoutMs: 600000, until: async () => (await stage(id)) === 'sending' });
    const toSending = performance.now() - ts;
    const td = performance.now();
    await call('POST', '/sandbox/advance-day', { token: admin, body: { days: 1 } });
    const dayMs = performance.now() - td;
    const counts = await db.one(`SELECT count(*)::int leads, count(*) FILTER (WHERE verification_status = 'valid')::int valid FROM leads WHERE campaign_id = $1`, [id]);
    const seqs = Number(await db.value('SELECT count(*) FROM email_sequences s JOIN leads l USING (lead_id) WHERE l.campaign_id = $1', [id]));
    const sentDay1 = Number(await db.value('SELECT count(*) FROM sends WHERE campaign_id = $1', [id]));
    pipeline.push({
      leads: n, analyzeMs: +a.ms.toFixed(0), launchToReviewMs: +toReview.toFixed(0), perStageMs: Object.fromEntries(js.map((j) => [j.stage, Math.round(j.ms)])),
      perLeadCopyMs: +(js.find((j) => j.stage === 'copy').ms / seqs).toFixed(1), startSendingMs: +toSending.toFixed(0), oneSimulatedDayMs: +dayMs.toFixed(0),
      validLeads: counts.valid, sequences: seqs, emailsOnDay1: sentDay1,
    });
    console.log(JSON.stringify(pipeline[pipeline.length - 1]));
    bigId = id;
  }

  // API latency on the 1000-lead campaign (30 sequential requests per endpoint)
  const camp = await db.one('SELECT * FROM campaigns WHERE campaign_id = $1', [bigId]);
  const endpoints = {
    'GET /campaigns': `/campaigns`,
    'GET /campaigns/:id/dashboard': `/campaigns/${bigId}/dashboard`,
    'GET /campaigns/:id/leads (50 per page)': `/campaigns/${bigId}/leads?page_size=50&page=5`,
    'GET /campaigns/:id/sequences (20 per page)': `/campaigns/${bigId}/sequences?page=3`,
    'GET /leads?q= (search)': '/leads?q=walker',
    'GET /campaigns/:id/audit': `/campaigns/${bigId}/audit`,
  };
  const latency = {};
  for (const [name, url] of Object.entries(endpoints)) {
    const times = [];
    for (let i = 0; i < 30; i++) { const r = await call('GET', url, { token: admin }); if (r.status !== 200) throw new Error(`${name} ${r.status}`); times.push(r.ms); }
    latency[name] = stats(times);
  }
  // webhook: reply events processed end to end (store, classify, update lead, notify)
  const token = require('../server/config').getSecrets().webhookToken;
  const leads = await db.query(`SELECT email FROM leads WHERE campaign_id = $1 AND external_lead_id IS NOT NULL LIMIT 100`, [bigId]);
  const texts = ['Thanks, but we are not interested.', 'Interested. Can you share pricing?', 'I am out of the office until Monday.', 'Not right now, try next quarter.'];
  const hookTimes = [];
  const th = performance.now();
  for (const [i, l] of leads.entries()) {
    const r = await call('POST', '/webhooks/instantly', { headers: { 'X-AIOBO-Token': token }, body: { event_type: 'reply_received', timestamp: new Date(Date.now() + i).toISOString(), campaign_id: camp.external_campaign_id, lead_email: l.email, email_id: `m-${i}`, reply_text: texts[i % texts.length] } });
    if (r.status !== 202) throw new Error('webhook failed');
    hookTimes.push(r.ms);
  }
  latency['POST /webhooks/instantly (reply_received)'] = { ...stats(hookTimes), throughputPerSecond: +(leads.length / ((performance.now() - th) / 1000)).toFixed(1) };
  // login with the production bcrypt cost (12)
  const loginTimes = [];
  for (let i = 0; i < 10; i++) loginTimes.push((await call('POST', '/auth/login', { body: { email: 'admin@measure.local', password: 'Admin1234' } })).ms);
  latency['POST /auth/login (bcrypt cost 12)'] = stats(loginTimes);
  for (const [k, v] of Object.entries(latency)) console.log(k, JSON.stringify(v));

  const out = {
    generated_at: new Date().toISOString(),
    source_sha256: require('./checksum').sourceChecksum().sha256,
    environment: { platform: `${os.type()} ${os.release()}`, cpu: os.cpus()[0].model, cores: os.cpus().length, memoryGb: +(os.totalmem() / 1e9).toFixed(1), node: process.version, database: 'embedded PostgreSQL (PGlite 0.6.3)', mode: 'sandbox providers, built-in AI engines' },
    databaseStartupMs: +startupMs.toFixed(0),
    pipeline,
    latency,
    note: 'Single run on the development machine (Linux container, 2 cores). Times include the sandbox providers but no real network calls; live providers add their own latency.',
  };
  fs.writeFileSync(path.join(ROOT, 'evidence', 'performance.json'), JSON.stringify(out, null, 2));
  server.close();
  await jobs.stop();
  await dbm.close();
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
}

main().catch((e) => { console.error(e); process.exit(1); });
