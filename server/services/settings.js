'use strict';
// Workspace settings stored as key/value JSON. Defaults come from the engine design document.
const { db } = require('../db');

const DEFAULTS = {
  reply_confidence_threshold: 0.7,   // interested replies at or above this confidence alert the owner
  bounce_pause_rate: 0.05,           // pause a campaign above 5% bounces (engine doc, error case F)
  complaint_pause_rate: 0.001,       // pause above 0.1% spam complaints
  min_sample_sends: 20,              // rates are not judged on fewer sends than this
  risky_max_rate: 0.30,              // more than 30% risky addresses triggers error case D
  unknown_alert_rate: 0.90,          // alert when more than 90% of replies cannot be classified
  linkedin_delay_hours: 3,           // LinkedIn connection request this long after the first email
  linkedin_daily_cap: 20,            // safe daily connection requests per campaign
  default_inbox_daily_limit: 30,
  warmup_week1_limit: 10,            // a new inbox sends at most 10/day in its first week
  warmup_week2_limit: 20,
  inbox_buffer_rate: 0.20,           // +20% safety buffer on required inboxes
  retention_days: 90,                // raw lead CSVs and webhook payloads are purged after 90 days
  job_stuck_hours: 24,
  research_max_empty_batches: 3,     // stop lead research after 3 batches in a row find nobody new
  research_max_failed_batches: 3,    // after 3 failed batches in a row, continue with the leads found so far
  sender_name: 'Umair Fareed',
  sender_company: '',
  sandbox_clock: null,               // simulated date-time used by the sandbox sending engine
  sandbox_auto_advance_seconds: 0,   // 0 = advance the sandbox day only from the dashboard button
  sandbox_failures: {},              // failure injection switches for testing error recovery
  public_url: '',                    // public HTTPS address of this app, needed for live Instantly webhooks
};

let cache = null;

async function load() {
  const rows = await db().query('SELECT key, value FROM settings');
  cache = { ...DEFAULTS };
  for (const r of rows) cache[r.key] = r.value;
  return cache;
}

async function all() {
  return cache ? { ...cache } : { ...(await load()) };
}

async function get(key) {
  const s = cache || (await load());
  return s[key] === undefined ? DEFAULTS[key] : s[key];
}

async function set(values) {
  for (const [key, value] of Object.entries(values)) {
    await db().query(
      `INSERT INTO settings(key, value, updated_at) VALUES ($1, $2::jsonb, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [key, JSON.stringify(value)],
    );
  }
  await load();
}

function invalidate() { cache = null; }

module.exports = { DEFAULTS, all, get, set, invalidate };
