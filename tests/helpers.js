'use strict';
// Test helpers: every test file runs in its own process with its own temporary data directory,
// an embedded database and the real Express app listening on a random local port.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { once } = require('events');

function setupEnv(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `aiobo-${name}-`));
  Object.assign(process.env, { DATA_DIR: dir, BCRYPT_ROUNDS: '4', QUIET: '1', JOB_BACKOFF_BASE_MS: '20', LOGIN_RATE_LIMIT: '1000' });
  return dir;
}

// With TEST_PG_URL set (for example postgres://postgres@127.0.0.1:55432/postgres) every test file gets
// a fresh database on a real PostgreSQL server instead of the embedded one.
async function freshPostgres() {
  const { Client } = require('pg');
  const admin = new Client({ connectionString: process.env.TEST_PG_URL });
  await admin.connect();
  const name = `aiobo_test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const url = new URL(process.env.TEST_PG_URL);
  url.pathname = `/${name}`;
  return url.toString();
}

async function startApp() {
  if (process.env.TEST_PG_URL) require('../server/config').databaseUrl = await freshPostgres();
  const dbm = require('../server/db');
  await dbm.init();
  const { createApp } = require('../server/app');
  const server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jobs = require('../server/services/jobQueue');
  return {
    base,
    db: dbm.db(),
    jobs,
    async close() {
      server.close();
      await jobs.stop();
      await dbm.close();
    },
  };
}

function client(base) {
  return async function call(method, url, { token, body, headers = {}, form } = {}) {
    const res = await fetch(`${base}/api/v1${url}`, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined && method !== 'GET' ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: form || (body !== undefined && method !== 'GET' ? JSON.stringify(body) : undefined),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, body: json, text, headers: res.headers };
  };
}

// Creates the first administrator, an owner and a second owner; returns their tokens.
async function bootstrap(call) {
  const a = await call('POST', '/setup', { body: { name: 'Test Admin', email: 'admin@test.local', password: 'Admin1234' } });
  const admin = a.body.token;
  for (const [name, email] of [['Owner One', 'owner1@test.local'], ['Owner Two', 'owner2@test.local']]) {
    await call('POST', '/users', { token: admin, body: { name, email, role: 'owner', password: 'Owner1234' } });
  }
  const o1 = (await call('POST', '/auth/login', { body: { email: 'owner1@test.local', password: 'Owner1234' } })).body.token;
  const o2 = (await call('POST', '/auth/login', { body: { email: 'owner2@test.local', password: 'Owner1234' } })).body.token;
  return { admin, owner: o1, owner2: o2 };
}

const campaignBody = (base, site = 'brightdesk', extra = {}) => ({
  // most tests check the human-review path, so automatic start is off unless a test turns it on
  website_input: `${base}/demo-sites/${site}/`, region: 'United Kingdom', max_leads: 40, auto_start: false, cadence: '3, 4', days_to_send: 10,
  schedule: { timezone: 'Europe/London', days: [0, 1, 2, 3, 4, 5, 6], from: '09:00', to: '17:00' }, ...extra,
});

async function addInboxes(call, token, n = 4, age = 30) {
  const emails = Array.from({ length: n }, (_, i) => `sender${i + 1}-${Math.random().toString(36).slice(2, 7)}@seller.example`);
  return call('POST', '/inboxes', { token, body: { emails: emails.join('\n'), daily_limit: 30, age_days: age } });
}

// Creates, analyses and launches a campaign, then waits until its copy is ready for review.
async function campaignInReview(ctx, call, token, opts = {}) {
  const c = (await call('POST', '/campaigns', { token, body: campaignBody(ctx.base, opts.site, opts.body) })).body.campaign;
  const a = await call('POST', `/campaigns/${c.campaign_id}/analyze`, { token });
  if (a.status !== 200) throw new Error(`analyze failed: ${a.text}`);
  const l = await call('POST', `/campaigns/${c.campaign_id}/launch`, { token });
  if (l.status !== 200) throw new Error(`launch failed: ${l.text}`);
  await ctx.jobs.drain({ timeoutMs: 60000, until: async () => ['review'].includes((await ctx.db.one('SELECT stage, status FROM campaigns WHERE campaign_id = $1', [c.campaign_id])).stage) || (await ctx.db.one('SELECT status FROM campaigns WHERE campaign_id = $1', [c.campaign_id])).status === 'paused' });
  let st = await ctx.db.one('SELECT stage, status, paused_reason FROM campaigns WHERE campaign_id = $1', [c.campaign_id]);
  // small sandbox lists can (correctly) trip the 30% risky-address rule; an operator would review and resume
  if (st.status === 'paused' && /risky/.test(st.paused_reason || '') && !opts.allowPaused) {
    await call('POST', `/campaigns/${c.campaign_id}/resume`, { token });
    await ctx.jobs.drain({ timeoutMs: 60000, until: async () => (await ctx.db.one('SELECT stage FROM campaigns WHERE campaign_id = $1', [c.campaign_id])).stage === 'review' });
    st = await ctx.db.one('SELECT stage, status, paused_reason FROM campaigns WHERE campaign_id = $1', [c.campaign_id]);
  }
  if (st.stage !== 'review' && !opts.allowPaused) {
    const jobs = await ctx.db.query('SELECT stage, status, retry_count, last_error FROM jobs WHERE campaign_id = $1 ORDER BY created_at', [c.campaign_id]);
    throw new Error(`campaign did not reach review: ${JSON.stringify({ ...st, jobs })}`);
  }
  return c.campaign_id;
}

async function startSending(ctx, call, token, id) {
  await call('POST', `/campaigns/${id}/sequences/approve`, { token, body: { all_grounded: true } });
  const r = await call('POST', `/campaigns/${id}/start-sending`, { token });
  if (r.status !== 200) throw new Error(`start-sending failed: ${r.text}`);
  await ctx.jobs.drain({ timeoutMs: 60000, until: async () => ['sending'].includes((await ctx.db.one('SELECT stage FROM campaigns WHERE campaign_id = $1', [id])).stage) || (await ctx.db.one('SELECT status FROM campaigns WHERE campaign_id = $1', [id])).status === 'paused' });
}

module.exports = { setupEnv, startApp, client, bootstrap, campaignBody, addInboxes, campaignInReview, startSending };
