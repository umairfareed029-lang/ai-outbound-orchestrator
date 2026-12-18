'use strict';
// Loads demonstration data by driving the real pipeline in sandbox mode:
//  1. "BrightDesk - UK support leaders": analysed, sourced, verified, written, approved and sending
//     (8 simulated days), so the dashboard, replies and audit trail have real content;
//  2. "RouteWise - US fleet managers": copy written and waiting for human review;
//  3. "PipelineForge - SaaS founders": website analysed, ICP ready, not launched.
// Usage (with the app stopped): node scripts/seed-demo.js
const bcrypt = require('bcryptjs');
const config = require('../server/config');
const dbm = require('../server/db');

const DEMO_USERS = [
  { name: 'Umair Fareed', email: 'admin@aiobo.test', password: 'Admin@2026', role: 'admin' },
  { name: 'Sara Malik', email: 'owner@aiobo.test', password: 'Owner@2026', role: 'owner' },
];

const INBOXES = [
  ['umair@trybrightdesk.example', 90], ['sales@trybrightdesk.example', 75], ['hello@getbrightdesk.example', 60], ['team@getbrightdesk.example', 45],
  ['umair@brightdesk-mail.example', 10], ['sara@brightdesk-mail.example', 9], ['outreach@brightdesk-hq.example', 2], ['growth@brightdesk-hq.example', 1],
];

async function seed({ quiet = false, baseUrl } = {}) {
  const log = (...a) => { if (!quiet) console.log(...a); };
  const db = dbm.db();
  const jobs = require('../server/services/jobQueue');
  const settings = require('../server/services/settings');
  const pipeline = require('../server/services/pipeline');
  const clock = require('../server/services/clock');
  const simulator = require('../server/sandbox/simulator');
  const base = baseUrl || `http://127.0.0.1:${config.port}`;

  const users = {};
  for (const u of DEMO_USERS) {
    const hash = await bcrypt.hash(u.password, config.bcryptRounds);
    users[u.role] = await db.one(
      `INSERT INTO users(name, email, password, role) VALUES ($1,$2,$3,$4)
       ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name RETURNING *`, [u.name, u.email, hash, u.role]);
  }
  await settings.set({ sender_name: 'Umair Fareed', sender_company: 'BrightDesk (demo)' });
  const now = await clock.sandboxNow();
  for (const [email, age] of INBOXES) {
    await db.query(
      `INSERT INTO inboxes(email_address, provider, daily_limit, warmup_started_at, warmup_stage) VALUES ($1,'sandbox',30,$2,$3) ON CONFLICT DO NOTHING`,
      [email, new Date(now.getTime() - age * 86400000).toISOString(), age >= 14 ? 'normal' : 'warmup'],
    );
  }
  log('users and inboxes created');

  const make = async (owner, name, site, region, maxLeads, source, gaps, tz) => db.one(
    `INSERT INTO campaigns(owner_id, name, website_input, region, max_leads, lead_source, cadence_config, days_to_send, schedule)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,10,$8::jsonb) RETURNING *`,
    [owner.user_id, name, `${base}/demo-sites/${site}/`, region, maxLeads, source, JSON.stringify({ gaps }), JSON.stringify({ timezone: tz, days: [1, 2, 3, 4, 5], from: '09:00', to: '17:00' })],
  );
  const waitStage = (id, stages) => jobs.drain({ timeoutMs: 120000, until: async () => stages.includes((await pipeline.getCampaign(id)).stage) });

  // 1. sending campaign
  const c1 = await make(users.owner, 'BrightDesk - UK support leaders', 'brightdesk', 'United Kingdom', 150, 'both', [3, 4, 7], 'Europe/London');
  await pipeline.analyze(c1.campaign_id);
  await pipeline.launch(c1.campaign_id, users.owner.user_id);
  await waitStage(c1.campaign_id, ['review']);
  await db.query(`UPDATE email_sequences s SET approved = true, approved_by = $2, approved_at = now() FROM leads l WHERE l.lead_id = s.lead_id AND l.campaign_id = $1 AND s.grounded`, [c1.campaign_id, users.owner.user_id]);
  await pipeline.startSending(c1.campaign_id, users.owner.user_id);
  await waitStage(c1.campaign_id, ['sending']);
  for (let d = 0; d < 8; d++) await simulator.advanceDay();
  log('campaign 1 sending');

  // 2. campaign waiting for review
  const c2 = await make(users.owner, 'RouteWise - US fleet managers', 'routewise', 'United States', 60, 'apollo', [3, 5], 'America/New_York');
  await pipeline.analyze(c2.campaign_id);
  await pipeline.launch(c2.campaign_id, users.owner.user_id);
  await waitStage(c2.campaign_id, ['review']);
  log('campaign 2 in review');

  // 3. analysed draft
  const c3 = await make(users.admin, 'PipelineForge - SaaS founders', 'pipelineforge', 'Canada', 100, 'apollo', [2, 4, 6], 'America/Toronto');
  await pipeline.analyze(c3.campaign_id);
  log('campaign 3 analysed');
  return { users: DEMO_USERS.map(({ email, password, role }) => ({ email, password, role })) };
}

async function main() {
  const fs = require('fs');
  const path = require('path');
  if (process.argv.includes('--reset')) {
    fs.rmSync(path.join(config.dataDir, 'pgdata'), { recursive: true, force: true });
    fs.rmSync(path.join(config.dataDir, 'objects'), { recursive: true, force: true });
    fs.rmSync(path.join(config.dataDir, 'outbox'), { recursive: true, force: true });
  }
  const db = await dbm.init();
  if (Number(await db.value('SELECT count(*) FROM users')) > 0) {
    console.log('The database already has users. Run "node scripts/seed-demo.js --reset" to wipe it and load the demo again.');
    await dbm.close();
    return;
  }
  const { createApp } = require('../server/app');
  const server = createApp().listen(config.port, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const out = await seed({});
  server.close();
  await dbm.close();
  console.log('Demo data loaded. Sign in with:');
  for (const u of out.users) console.log(`  ${u.role.padEnd(6)} ${u.email}  /  ${u.password}`);
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });

module.exports = { seed, DEMO_USERS };
