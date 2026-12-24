'use strict';
// Inboxes, providers, settings, notifications, compliance and the sandbox controls.
const { db } = require('../db');
const v = require('../utils/validate');
const { notFound, conflict, badRequest } = require('../utils/errors');
const providers = require('../services/providers');
const settings = require('../services/settings');
const audit = require('../services/audit');
const compliance = require('../services/compliance');
const allocation = require('../services/allocation');
const clock = require('../services/clock');
const simulator = require('../sandbox/simulator');
const sandboxProviders = require('../sandbox/providers');
const config = require('../config');

// ---------- inboxes ----------

async function inboxMode() { return (await providers.isLive('instantly')) ? 'live' : 'sandbox'; }

exports.inboxes = async (_req, res) => {
  const mode = await inboxMode();
  const now = await clock.now(mode);
  const s = await settings.all();
  const rows = await db().query(
    `SELECT i.*, c.name AS campaign_name, c.status AS campaign_status,
            (SELECT count(*)::int FROM sends x WHERE x.inbox_id = i.inbox_id) AS total_sends,
            (SELECT count(*)::int FROM sends x WHERE x.inbox_id = i.inbox_id AND x.bounced) AS total_bounces
     FROM inboxes i LEFT JOIN campaigns c ON c.campaign_id = i.campaign_id ORDER BY i.warmup_started_at, i.email_address`,
  );
  const today = now.toISOString().slice(0, 10);
  res.json({
    mode,
    clock: now.toISOString(),
    inboxes: rows.map((i) => ({ ...i, age_days: allocation.ageDays(i, now), today_limit: allocation.effectiveLimit(i, now, s), sent_today: i.sent_today_date === today ? i.sent_today : 0 })),
    defaults: { daily_limit: s.default_inbox_daily_limit, week1: s.warmup_week1_limit, week2: s.warmup_week2_limit },
  });
};

exports.createInboxes = async (req, res) => {
  const lines = (Array.isArray(req.body.emails) ? req.body.emails : String(req.body.emails || req.body.email_address || '').split(/[\s,;]+/)).map((x) => String(x).trim()).filter(Boolean);
  if (!lines.length) throw badRequest('Enter at least one sending email address.');
  if (lines.length > 200) throw badRequest('Add at most 200 inboxes at a time.');
  const daily = v.int(req.body.daily_limit ?? (await settings.get('default_inbox_daily_limit')), 'Daily limit', { min: 1, max: 200 });
  const age = v.int(req.body.age_days ?? 0, 'Inbox age (days)', { min: 0, max: 3650 });
  const mode = await inboxMode();
  const now = await clock.now(mode);
  const started = new Date(now.getTime() - age * 86400000).toISOString();
  const stage = age >= 14 ? 'normal' : 'warmup';
  const created = []; const skipped = [];
  for (const raw of lines) {
    const email = v.email(raw, `Inbox ${raw}`);
    const rows = await db().query(
      `INSERT INTO inboxes(email_address, provider, daily_limit, warmup_started_at, warmup_stage) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (email_address) DO NOTHING RETURNING inbox_id`,
      [email, mode === 'live' ? 'instantly' : 'sandbox', daily, started, stage],
    );
    (rows.length ? created : skipped).push(email);
  }
  await audit.log({ entityType: 'inbox', action: 'inboxes_added', prompt: `${lines.length} address(es), limit ${daily}/day, age ${age} days`, response: `created ${created.length}, already existed ${skipped.length}`, actorId: req.user.user_id });
  res.status(201).json({ created, skipped });
};

exports.updateInbox = async (req, res) => {
  const id = v.uuid(req.params.id, 'inbox id');
  const i = await db().one('SELECT * FROM inboxes WHERE inbox_id = $1', [id]);
  if (!i) throw notFound('Inbox');
  const daily = req.body.daily_limit === undefined ? i.daily_limit : v.int(req.body.daily_limit, 'Daily limit', { min: 1, max: 200 });
  let { state, warmup_stage: stage, quarantine_reason: reason } = i;
  if (req.body.action === 'pause') { state = 'paused'; reason = reason || 'Paused by an administrator.'; }
  if (req.body.action === 'resume') {
    state = 'active';
    if (stage === 'paused') { stage = 'warmup'; } // a quarantined inbox warms up again before full volume
    reason = null;
  }
  const out = await db().one(
    `UPDATE inboxes SET daily_limit = $2, state = $3, warmup_stage = $4, quarantine_reason = $5,
       warmup_started_at = CASE WHEN $6 THEN now() ELSE warmup_started_at END, last_state_change_at = now() WHERE inbox_id = $1 RETURNING *`,
    [id, daily, state, stage, reason, req.body.action === 'resume' && i.warmup_stage === 'paused'],
  );
  if (req.body.action === 'resume' && i.warmup_stage === 'paused' && i.provider === 'sandbox') {
    await db().query('UPDATE inboxes SET warmup_started_at = $2 WHERE inbox_id = $1', [id, (await clock.now('sandbox')).toISOString()]);
  }
  await audit.log({ campaignId: i.campaign_id, entityType: 'inbox', entityId: id, action: 'inbox_updated', prompt: JSON.stringify(req.body), response: `${i.warmup_stage}/${i.state} -> ${out.warmup_stage}/${out.state}, limit ${daily}`, actorId: req.user.user_id });
  res.json({ inbox: out });
};

exports.deleteInbox = async (req, res) => {
  const id = v.uuid(req.params.id, 'inbox id');
  const i = await db().one('SELECT i.*, c.status FROM inboxes i LEFT JOIN campaigns c ON c.campaign_id = i.campaign_id WHERE i.inbox_id = $1', [id]);
  if (!i) throw notFound('Inbox');
  if (i.campaign_id && i.status === 'running') throw conflict('This inbox is sending for a running campaign. Pause the campaign first.');
  await db().query('DELETE FROM inboxes WHERE inbox_id = $1', [id]);
  await audit.log({ entityType: 'inbox', entityId: id, action: 'inbox_deleted', prompt: i.email_address, response: 'Deleted', actorId: req.user.user_id });
  res.json({ ok: true });
};

// ---------- providers ----------

exports.providers = async (_req, res) => {
  const { webhookToken } = config.getSecrets();
  const publicUrl = (await settings.get('public_url')) || config.publicUrl;
  res.json({ providers: await providers.list(), webhook: { path: '/api/v1/webhooks/instantly', token: webhookToken, public_url: publicUrl || null } });
};

// Connection status without credentials, for every signed-in user (shown on the New Campaign screen).
exports.providerStatus = async (_req, res) => {
  res.json({ providers: (await providers.list()).map((p) => ({ provider: p.provider, label: p.label, purpose: p.purpose, mode: p.mode, status: p.status })) });
};

// POST /api/v1/providers/connect (SDD 1.6): store a credential and test it.
exports.connect = async (req, res) => {
  const name = v.oneOf(req.body.provider, 'Provider', Object.keys(providers.CATALOG));
  const mode = v.oneOf(req.body.mode || 'live', 'Mode', ['sandbox', 'live']);
  const cfg = req.body.config && typeof req.body.config === 'object' ? req.body.config : {};
  if (name === 'llm' && cfg.kind) v.oneOf(cfg.kind, 'LLM type', ['openai', 'anthropic', 'openai_compatible']);
  if (cfg.baseUrl) cfg.baseUrl = v.url(cfg.baseUrl, 'Base URL').replace(/\/$/, '');
  if (cfg.model !== undefined) cfg.model = v.str(cfg.model, 'Model', { required: true, max: 100 });
  if (name === 'research') {
    if (cfg.leadsPerBatch !== undefined) cfg.leadsPerBatch = v.int(cfg.leadsPerBatch, 'Leads per batch', { min: 1, max: 25 });
    if (cfg.searchesPerBatch !== undefined) cfg.searchesPerBatch = v.int(cfg.searchesPerBatch, 'Web searches per batch', { min: 1, max: 20 });
    if (cfg.fetchesPerBatch !== undefined) cfg.fetchesPerBatch = v.int(cfg.fetchesPerBatch, 'Page fetches per batch', { min: 0, max: 30 });
  }
  if (name === 'smtp') {
    if (cfg.port !== undefined) cfg.port = v.int(cfg.port, 'SMTP port', { min: 1, max: 65535 });
    if (cfg.from) cfg.from = v.str(cfg.from, 'From address', { max: 254 });
  }
  const secret = req.body.secret === undefined ? undefined : v.str(req.body.secret, providers.CATALOG[name].secretLabel, { max: 2000 });
  if (secret && ['linkedin', 'slack'].includes(name)) v.url(secret, providers.CATALOG[name].secretLabel);
  await providers.save(name, { mode, secret, config: cfg }, req.user.user_id);
  await audit.log({ entityType: 'provider', action: 'provider_saved', prompt: `${name}: mode ${mode}${secret ? ', new credential' : ''}`, response: JSON.stringify(cfg), actorId: req.user.user_id });
  const test = mode === 'live' && req.body.test !== false ? await testProvider(name) : null;
  res.json({ provider: (await providers.list()).find((p) => p.provider === name), test });
};

async function testProvider(name) {
  try {
    let result;
    if (name === 'llm') {
      const llm = require('../agents/llm');
      const cfg = await llm.settingsFor();
      if (!cfg) result = { ok: true, detail: 'Built-in rules are used (no live model).' };
      else {
        const r = await llm.chat({ system: 'Reply with the JSON {"ok": true}.', user: 'ping', maxTokens: 20, cfg });
        result = { ok: true, detail: `Model ${r.model} answered.` };
      }
    } else if (name === 'smtp') {
      const p = await providers.get('smtp');
      if (p.mode !== 'live') result = { ok: true, detail: 'Sandbox: emails are written to the data/outbox folder.' };
      else {
        const nodemailer = require('nodemailer');
        await nodemailer.createTransport({ host: p.config.host, port: Number(p.config.port || 587), secure: Boolean(p.config.secure), auth: p.config.user ? { user: p.config.user, pass: p.secret || '' } : undefined }).verify();
        result = { ok: true, detail: `SMTP server ${p.config.host} accepted the login.` };
      }
    } else if (name === 'slack') {
      await require('../services/mailer').slack('AI Outbound Orchestrator: test message.');
      result = { ok: true, detail: 'Test message sent.' };
    } else {
      result = await (await providers.connector(name)).test();
    }
    await providers.markTested(name, true);
    return result;
  } catch (e) {
    await providers.markTested(name, false, e.message);
    return { ok: false, detail: e.message };
  }
}

exports.testProvider = async (req, res) => {
  const name = v.oneOf(req.params.name, 'Provider', Object.keys(providers.CATALOG));
  res.json({ test: await testProvider(name), provider: (await providers.list()).find((p) => p.provider === name) });
};

// ---------- settings ----------

const EDITABLE = {
  reply_confidence_threshold: (x) => v.num(x, 'Reply confidence threshold', { min: 0.3, max: 0.99 }),
  bounce_pause_rate: (x) => v.num(x, 'Bounce pause rate', { min: 0.01, max: 0.2 }),
  complaint_pause_rate: (x) => v.num(x, 'Complaint pause rate', { min: 0.0005, max: 0.05 }),
  min_sample_sends: (x) => v.int(x, 'Minimum sample', { min: 5, max: 1000 }),
  risky_max_rate: (x) => v.num(x, 'Risky limit', { min: 0.05, max: 0.9 }),
  linkedin_delay_hours: (x) => v.int(x, 'LinkedIn delay', { min: 1, max: 72 }),
  linkedin_daily_cap: (x) => v.int(x, 'LinkedIn daily cap', { min: 1, max: 100 }),
  default_inbox_daily_limit: (x) => v.int(x, 'Default inbox limit', { min: 1, max: 200 }),
  warmup_week1_limit: (x) => v.int(x, 'Week 1 limit', { min: 1, max: 50 }),
  warmup_week2_limit: (x) => v.int(x, 'Week 2 limit', { min: 1, max: 100 }),
  inbox_buffer_rate: (x) => v.num(x, 'Inbox buffer', { min: 0, max: 1 }),
  retention_days: (x) => v.int(x, 'Retention days', { min: 7, max: 3650 }),
  sender_name: (x) => v.str(x, 'Sender name', { required: true, max: 100 }),
  sender_company: (x) => v.str(x, 'Sender company', { max: 100 }),
  public_url: (x) => (x ? v.url(x, 'Public URL').replace(/\/$/, '') : ''),
  sandbox_auto_advance_seconds: (x) => v.int(x, 'Auto-advance', { min: 0, max: 3600 }),
  sandbox_failures: (x) => {
    const allowed = ['scrape_fail', 'research_rate_limit', 'research_down', 'research_exhausted', 'verify_high_risky', 'instantly_fail_once', 'bounce_spike', 'linkedin_throttle'];
    if (!x || typeof x !== 'object') throw badRequest('Invalid failure settings.');
    const out = {};
    for (const [k, val] of Object.entries(x)) {
      if (!allowed.includes(k)) throw badRequest(`Unknown failure switch ${k}.`);
      if (val) out[k] = typeof val === 'number' ? v.int(val, k, { min: 1, max: 10 }) : true;
    }
    return out;
  },
};

exports.getSettings = async (_req, res) => res.json({ settings: await settings.all() });

exports.updateSettings = async (req, res) => {
  const updates = {};
  for (const [k, val] of Object.entries(req.body || {})) {
    if (!EDITABLE[k]) throw badRequest(`Setting ${k} cannot be changed here.`);
    updates[k] = EDITABLE[k](val);
  }
  await settings.set(updates);
  if (updates.sandbox_failures) sandboxProviders.resetCounters();
  await audit.log({ entityType: 'settings', action: 'settings_updated', prompt: JSON.stringify(req.body), response: 'Saved', actorId: req.user.user_id });
  res.json({ settings: await settings.all() });
};

// ---------- notifications ----------

exports.notifications = async (req, res) => {
  const rows = await db().query('SELECT * FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 200', [req.user.user_id]);
  res.json({ notifications: rows, unread: rows.filter((n) => !n.read_at).length });
};

exports.readNotification = async (req, res) => {
  await db().query('UPDATE notifications SET read_at = now() WHERE notification_id = $1 AND user_id = $2 AND read_at IS NULL', [v.uuid(req.params.id, 'notification id'), req.user.user_id]);
  res.json({ ok: true });
};

exports.readAll = async (req, res) => {
  await db().query('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL', [req.user.user_id]);
  res.json({ ok: true });
};

// ---------- compliance ----------

exports.suppression = async (_req, res) => {
  res.json({ entries: await db().query('SELECT email_hash, email, reason, source, created_at FROM suppression_list ORDER BY created_at DESC LIMIT 500') });
};

exports.addSuppression = async (req, res) => {
  const email = v.email(req.body.email);
  await compliance.suppress(email, 'manual', `added by ${req.user.email}`);
  await db().query(`UPDATE leads SET status = 'unsubscribed', next_due_at = NULL WHERE lower(email) = $1 AND status IN ('pending','uploaded','sent')`, [email]);
  await audit.log({ entityType: 'compliance', action: 'suppression_added', prompt: email, response: 'Added to suppression list', actorId: req.user.user_id });
  res.status(201).json({ ok: true });
};

exports.erase = async (req, res) => {
  const email = v.email(req.body.email);
  res.json(await compliance.erase(email, req.user.user_id));
};

exports.retention = async (req, res) => {
  const out = await compliance.runRetention();
  await audit.log({ entityType: 'compliance', action: 'retention_run', prompt: `Retention ${out.days} days`, response: JSON.stringify(out), actorId: req.user.user_id });
  res.json(out);
};

// ---------- sandbox ----------

exports.advanceDay = async (req, res) => {
  const days = v.int(req.body.days ?? 1, 'Days', { min: 1, max: 30 });
  const reports = [];
  for (let i = 0; i < days; i++) reports.push(await simulator.advanceDay());
  await audit.log({ entityType: 'sandbox', action: 'sandbox_advance', prompt: `Advance ${days} day(s)`, response: JSON.stringify(reports.map((r) => ({ date: r.date, campaigns: (r.campaigns || []).length }))), actorId: req.user.user_id });
  res.json({ reports, clock: (await clock.now('sandbox')).toISOString() });
};
