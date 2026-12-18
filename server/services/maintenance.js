'use strict';
// Background housekeeping every 15 seconds: stuck-job alerts, live LinkedIn touches, inbox state and the
// bounce/complaint auto-pause for live campaigns, daily retention purge and the optional sandbox auto-advance.
const { db } = require('../db');
const config = require('../config');
const jobs = require('./jobQueue');
const linkedin = require('./linkedin');
const allocation = require('./allocation');
const deliverability = require('./deliverability');
const compliance = require('./compliance');
const settings = require('./settings');
const simulator = require('../sandbox/simulator');

let timer = null;
let lastRetentionDay = null;
let lastAdvance = Date.now();
let running = false;

async function runOnce() {
  if (running) return;
  running = true;
  try {
    await jobs.checkStuck();
    await linkedin.processDue(new Date(), 'live');
    const live = await db().query(`SELECT campaign_id FROM campaigns WHERE provider_mode = 'live' AND stage = 'sending'`);
    for (const c of live) {
      await allocation.evaluateAll(c.campaign_id, new Date());
      await deliverability.evaluateCampaign(c.campaign_id); // in sandbox mode the simulator does this each day
    }
    const today = new Date().toISOString().slice(0, 10);
    if (lastRetentionDay !== today) { lastRetentionDay = today; await compliance.runRetention(); }
    const auto = await settings.get('sandbox_auto_advance_seconds');
    if (auto > 0 && Date.now() - lastAdvance >= auto * 1000) { lastAdvance = Date.now(); await simulator.advanceDay(); }
  } catch (e) {
    if (!config.quiet) console.error('[maintenance]', e.message);
  } finally {
    running = false;
  }
}

function start(intervalMs = 15000) {
  if (!timer) timer = setInterval(runOnce, intervalMs);
}
function stop() { if (timer) clearInterval(timer); timer = null; }

module.exports = { start, stop, runOnce };
