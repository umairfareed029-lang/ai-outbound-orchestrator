'use strict';
// Inbox allocation and warmup (engine doc section 6).
//   required_daily_sends = ceil(N / D);  required_inboxes = ceil(required_daily_sends / L);  +20% buffer
// Inboxes are assigned older-first (then by reputation). Each inbox follows a state machine:
//   warmup -> normal -> throttled -> paused, with new inboxes limited to 10/day in their first week.
const { db } = require('../db');
const settings = require('./settings');
const audit = require('./audit');
const notifier = require('./notifier');

const DAY = 86400000;

function requirement({ leads, days, perInbox, buffer }) {
  const requiredDaily = Math.ceil(leads / Math.max(1, days));
  const requiredInboxes = Math.ceil(requiredDaily / Math.max(1, perInbox));
  const withBuffer = Math.ceil(requiredInboxes * (1 + buffer));
  return { requiredDaily, requiredInboxes, withBuffer };
}

function ageDays(inbox, now) {
  return Math.max(0, Math.floor((new Date(now) - new Date(inbox.warmup_started_at)) / DAY));
}

function effectiveLimit(inbox, now, s) {
  if (inbox.state !== 'active' || inbox.warmup_stage === 'paused') return 0;
  if (inbox.warmup_stage === 'throttled') return Math.max(1, Math.floor(inbox.daily_limit / 2));
  if (inbox.warmup_stage === 'warmup') {
    const age = ageDays(inbox, now);
    if (age < 7) return Math.min(s.warmup_week1_limit, inbox.daily_limit);
    if (age < 14) return Math.min(s.warmup_week2_limit, inbox.daily_limit);
  }
  return inbox.daily_limit;
}

// Plan for a campaign: how many inboxes it needs and which free inboxes would be used.
async function plan(campaign, approvedLeads, now) {
  const s = await settings.all();
  const req = requirement({ leads: approvedLeads, days: campaign.days_to_send, perInbox: s.default_inbox_daily_limit, buffer: s.inbox_buffer_rate });
  const already = await db().query('SELECT * FROM inboxes WHERE campaign_id = $1 ORDER BY warmup_started_at', [campaign.campaign_id]);
  const free = await db().query(
    `SELECT * FROM inboxes WHERE campaign_id IS NULL AND state = 'active' AND warmup_stage <> 'paused'
     ORDER BY warmup_started_at ASC, reputation DESC, email_address`,
  );
  const chosen = already.length ? already : free.slice(0, req.withBuffer);
  const capacity = chosen.reduce((sum, i) => sum + effectiveLimit(i, now, s), 0);
  return {
    ...req,
    leads: approvedLeads,
    days: campaign.days_to_send,
    perInbox: s.default_inbox_daily_limit,
    buffer: s.inbox_buffer_rate,
    freeInboxes: free.length,
    chosen: chosen.map((i) => ({ inbox_id: i.inbox_id, email_address: i.email_address, warmup_stage: i.warmup_stage, age_days: ageDays(i, now), today_limit: effectiveLimit(i, now, s), reputation: i.reputation })),
    capacityToday: capacity,
    shortfall: Math.max(0, req.withBuffer - chosen.length),
    estimatedDays: capacity ? Math.ceil(approvedLeads / capacity) : null,
  };
}

async function assign(campaign, approvedLeads, now, tx) {
  const p = await plan(campaign, approvedLeads, now);
  const q = tx || db();
  for (const c of p.chosen) await q.query('UPDATE inboxes SET campaign_id = $1 WHERE inbox_id = $2 AND (campaign_id IS NULL OR campaign_id = $1)', [campaign.campaign_id, c.inbox_id]);
  await audit.log({
    campaignId: campaign.campaign_id, entityType: 'campaign', entityId: campaign.campaign_id, action: 'inbox_allocation',
    prompt: `N=${approvedLeads} leads, D=${campaign.days_to_send} days, L=${p.perInbox}/inbox/day, buffer=${Math.round(p.buffer * 100)}%`,
    response: `required_daily_sends=${p.requiredDaily}, required_inboxes=${p.requiredInboxes}, with buffer=${p.withBuffer}; assigned ${p.chosen.length}: ${p.chosen.map((c) => c.email_address).join(', ')}`,
    model: 'allocation-v1',
  }, tx);
  return p;
}

async function release(campaignId) {
  await db().query('UPDATE inboxes SET campaign_id = NULL WHERE campaign_id = $1', [campaignId]);
}

// Re-evaluates the state machine for one inbox from its last 7 days of sends.
async function evaluateInbox(inbox, now) {
  const s = await settings.all();
  const st = await db().one(
    `SELECT count(*)::int AS sends, count(*) FILTER (WHERE bounced)::int AS bounces, count(*) FILTER (WHERE complaint)::int AS complaints
     FROM sends WHERE inbox_id = $1 AND sent_at > $2::timestamptz - interval '7 days'`,
    [inbox.inbox_id, new Date(now).toISOString()],
  );
  let { reputation } = inbox;
  const enough = st.sends >= s.min_sample_sends;
  const bounceRate = enough ? st.bounces / st.sends : null;
  if (enough) reputation = Math.max(0, Math.min(1, 1 - 8 * bounceRate - 100 * (st.complaints / st.sends)));
  let next = inbox.warmup_stage;
  let reason = null;
  if (inbox.warmup_stage !== 'paused' && bounceRate !== null && bounceRate > s.bounce_pause_rate) {
    next = 'paused';
    reason = `Bounce rate ${(bounceRate * 100).toFixed(1)}% over the last 7 days is above ${(s.bounce_pause_rate * 100).toFixed(0)}%. Check SPF, DKIM and DMARC before resuming.`;
  } else if (inbox.warmup_stage === 'warmup' && ageDays(inbox, now) >= 14) next = 'normal';
  else if (inbox.warmup_stage === 'normal' && ((bounceRate !== null && bounceRate > 0.03) || reputation < 0.6)) next = 'throttled';
  else if (inbox.warmup_stage === 'throttled' && bounceRate !== null && bounceRate < 0.02 && reputation >= 0.75) next = 'normal';

  await db().query('UPDATE inboxes SET reputation = $2 WHERE inbox_id = $1', [inbox.inbox_id, Number(reputation.toFixed(3))]);
  if (next !== inbox.warmup_stage) {
    await db().query(
      `UPDATE inboxes SET warmup_stage = $2::varchar, state = CASE WHEN $2::varchar = 'paused' THEN 'paused' ELSE state END,
       quarantine_reason = CASE WHEN $2::varchar = 'paused' THEN $3 ELSE quarantine_reason END, last_state_change_at = now() WHERE inbox_id = $1`,
      [inbox.inbox_id, next, reason],
    );
    await audit.log({
      campaignId: inbox.campaign_id, entityType: 'inbox', entityId: inbox.inbox_id, action: 'inbox_state_change',
      prompt: `${inbox.email_address}: ${st.sends} sends, ${st.bounces} bounces, ${st.complaints} complaints in 7 days; age ${ageDays(inbox, now)} days`,
      response: `${inbox.warmup_stage} -> ${next}${reason ? ` (${reason})` : ''}`, model: 'warmup-state-machine-v1',
    });
    if (next === 'paused') {
      await notifier.notify({ level: 'critical', kind: 'inbox_quarantined', campaignId: inbox.campaign_id, link: '/inboxes', title: `Inbox ${inbox.email_address} quarantined`, body: reason, dedupeKey: `inbox_paused:${inbox.inbox_id}:${new Date(now).toISOString().slice(0, 10)}` });
    }
  }
  return { from: inbox.warmup_stage, to: next, reputation, ...st };
}

async function evaluateAll(campaignId, now) {
  const inboxes = await db().query(campaignId ? 'SELECT * FROM inboxes WHERE campaign_id = $1' : 'SELECT * FROM inboxes', campaignId ? [campaignId] : []);
  const out = [];
  for (const i of inboxes) out.push(await evaluateInbox(i, now));
  return out;
}

module.exports = { requirement, effectiveLimit, ageDays, plan, assign, release, evaluateInbox, evaluateAll };
