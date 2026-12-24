'use strict';
// Sandbox sending engine: stands in for Instantly. Each call to advanceDay() moves the simulated
// clock forward one day, sends that day's emails within every inbox's warmup limit and sending
// window, and produces bounces and replies. All outcomes are delivered as Instantly-format webhook
// events through the same code path that handles live webhooks.
const { db } = require('../db');
const clock = require('../services/clock');
const settings = require('../services/settings');
const allocation = require('../services/allocation');
const webhooks = require('../services/webhooks');
const deliverability = require('../services/deliverability');
const linkedin = require('../services/linkedin');
const notifier = require('../services/notifier');
const audit = require('../services/audit');
const { rng } = require('../utils/rng');
const { CORPUS } = require('./replyCorpus');

const REPLY_P = [0, 0.045, 0.03, 0.022, 0.015]; // reply probability by step
const REPLY_MIX = [['interested', 26], ['not_interested', 22], ['unsubscribe', 10], ['ooo', 16], ['follow_up_required', 16], ['spam', 6], ['complaint', 0.8]];

async function deliverDue(now) {
  const due = await db().query(`SELECT * FROM sandbox_events WHERE NOT delivered AND deliver_at <= $1 ORDER BY deliver_at`, [now.toISOString()]);
  for (const e of due) {
    await webhooks.processInstantlyEvent(e.payload);
    await db().query('UPDATE sandbox_events SET delivered = true WHERE event_id = $1', [e.event_id]);
  }
  return due.length;
}

async function sendDay(c, now, s, failures) {
  const { weekday } = clock.localParts(now, c.schedule.timezone || 'Europe/London');
  if (!(c.schedule.days || [1, 2, 3, 4, 5]).includes(weekday)) return { sent: 0, skipped: 'not a sending day' };
  const inboxes = await db().query(`SELECT * FROM inboxes WHERE campaign_id = $1 AND state = 'active' AND warmup_stage <> 'paused' ORDER BY warmup_started_at`, [c.campaign_id]);
  const today = now.toISOString().slice(0, 10);
  const room = new Map(inboxes.map((i) => [i.inbox_id, allocation.effectiveLimit(i, now, s) - (i.sent_today_date === today ? i.sent_today : 0)]));
  const total = 1 + ((c.cadence_config && c.cadence_config.gaps) || []).length;
  const due = await db().query(
    `SELECT l.*, s.subject AS seq_subject FROM leads l JOIN email_sequences s ON s.lead_id = l.lead_id
     WHERE l.campaign_id = $1 AND l.status IN ('uploaded','sent') AND l.next_due_at IS NOT NULL AND l.next_due_at <= $2 AND l.current_step < $3
     ORDER BY l.current_step DESC, l.added_at`,
    [c.campaign_id, now.toISOString(), total],
  );
  let sent = 0; let bounced = 0; let replies = 0; let rr = 0;
  for (const lead of due) {
    let inbox = lead.inbox_id && room.get(lead.inbox_id) > 0 ? inboxes.find((i) => i.inbox_id === lead.inbox_id) : null;
    if (!inbox && (!lead.inbox_id || !room.has(lead.inbox_id))) {
      for (let k = 0; k < inboxes.length && !inbox; k++) {
        const cand = inboxes[(rr + k) % inboxes.length];
        if (room.get(cand.inbox_id) > 0) { inbox = cand; rr = (rr + k + 1) % inboxes.length; }
      }
    }
    if (!inbox) continue; // no capacity today (or the lead's own inbox is full)
    room.set(inbox.inbox_id, room.get(inbox.inbox_id) - 1);
    const step = lead.current_step + 1;
    const at = new Date(now.getTime() + (sent % 480) * 60000); // spread across the sending window
    const emailId = `sbx-${lead.lead_id}-${step}`;
    await webhooks.processInstantlyEvent({
      event_type: 'email_sent', timestamp: at.toISOString(), campaign_id: c.external_campaign_id, lead_email: lead.email, email_account: inbox.email_address,
      step, email_id: emailId, email_subject: step === 1 ? lead.seq_subject : `Re: ${lead.seq_subject}`, is_first: step === 1,
    });
    sent++;
    const r = rng(`${lead.lead_id}:${step}`);
    let pBounce = lead.verification_status === 'valid' ? 0.012 : 0.08;
    if (inbox.reputation < 0.7) pBounce += 0.02;
    if (failures.bounce_spike) pBounce = 0.3; // strong enough to cross the 5% limit on any list size (DEF-19)
    if (r.chance(pBounce)) {
      bounced++;
      await webhooks.processInstantlyEvent({ event_type: 'email_bounced', timestamp: new Date(at.getTime() + 60000).toISOString(), campaign_id: c.external_campaign_id, lead_email: lead.email, email_account: inbox.email_address, email_id: emailId, step, bounce_type: 'hard', bounce_reason: 'invalid_recipient' });
      continue;
    }
    if (r.chance(REPLY_P[Math.min(step, 4)])) {
      const kind = r.weighted(REPLY_MIX);
      const texts = CORPUS[kind];
      const text = r.pick(texts).replace('{first}', lead.first_name).replace('{company}', lead.company_name || 'us').replace('{n}', String(r.int(10000, 99999)));
      const delayHours = kind === 'ooo' || kind === 'spam' ? 1 : r.int(3, 40);
      await db().query('INSERT INTO sandbox_events(campaign_id, deliver_at, payload) VALUES ($1,$2,$3::jsonb)', [c.campaign_id, new Date(at.getTime() + delayHours * 3600000).toISOString(), JSON.stringify({
        event_type: 'reply_received', timestamp: new Date(at.getTime() + delayHours * 3600000).toISOString(), campaign_id: c.external_campaign_id, lead_email: lead.email,
        email_account: inbox.email_address, email_id: `sbx-reply-${lead.lead_id}-${step}`, reply_subject: `Re: ${lead.seq_subject}`, reply_text: text, step,
      })]);
      replies++;
    }
  }
  return { sent, bounced, repliesScheduled: replies, inboxes: inboxes.length };
}

async function checkCompletion(c) {
  const open = await db().one(
    `SELECT count(*) FILTER (WHERE status IN ('uploaded','sent') AND next_due_at IS NOT NULL)::int AS open FROM leads WHERE campaign_id = $1`, [c.campaign_id],
  );
  const pending = Number(await db().value('SELECT count(*) FROM sandbox_events WHERE campaign_id = $1 AND NOT delivered', [c.campaign_id]));
  if (open.open === 0 && pending === 0) {
    await db().query(`UPDATE campaigns SET status = 'done', stage = 'completed', completed_at = now(), updated_at = now() WHERE campaign_id = $1 AND status = 'running'`, [c.campaign_id]);
    await allocation.release(c.campaign_id);
    await audit.log({ campaignId: c.campaign_id, entityType: 'campaign', entityId: c.campaign_id, action: 'completed', prompt: 'All sequence steps finished', response: 'Campaign marked done; inboxes released to the pool.' });
    await notifier.notify({ level: 'info', kind: 'campaign_done', campaignId: c.campaign_id, link: `/campaigns/${c.campaign_id}`, title: `Campaign "${c.name}" finished`, body: 'Every lead has completed its sequence.', dedupeKey: `done:${c.campaign_id}` });
    return true;
  }
  return false;
}

let running = false;

async function advanceDay() {
  if (running) return { busy: true };
  running = true;
  try {
    const now = await clock.advanceSandbox(1);
    const s = await settings.all();
    const failures = s.sandbox_failures || {};
    const delivered = await deliverDue(now);
    const campaigns = await db().query(`SELECT * FROM campaigns WHERE provider_mode = 'sandbox' AND stage = 'sending' AND status = 'running' ORDER BY created_at`);
    const report = [];
    for (const c of campaigns) {
      const fresh = await db().one('SELECT status FROM campaigns WHERE campaign_id = $1', [c.campaign_id]);
      if (fresh.status !== 'running') continue;
      const r = await sendDay(c, now, s, failures);
      await allocation.evaluateAll(c.campaign_id, now);
      const health = await deliverability.evaluateCampaign(c.campaign_id);
      const done = await checkCompletion(c);
      report.push({ campaign_id: c.campaign_id, name: c.name, ...r, bounceRate: Number(health.bounceRate.toFixed(3)), paused: health.paused, done });
    }
    const li = await linkedin.processDue(now, 'sandbox');
    return { date: now.toISOString(), repliesDelivered: delivered, linkedin: li, campaigns: report };
  } finally {
    running = false;
  }
}

module.exports = { advanceDay, sendDay, deliverDue, checkCompletion };
