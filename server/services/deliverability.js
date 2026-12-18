'use strict';
// Deliverability guard (engine doc, error case F): pauses a campaign when bounces exceed 5% or spam
// complaints exceed 0.1% (judged only after a minimum number of sends), quarantines the inbox that
// caused it, and produces the banner shown on the campaign dashboard.
const { db } = require('../db');
const settings = require('./settings');
const audit = require('./audit');
const pipeline = require('./pipeline');

async function stats(campaignId) {
  return db().one(
    `SELECT count(*)::int AS sends, count(*) FILTER (WHERE bounced)::int AS bounces, count(*) FILTER (WHERE complaint)::int AS complaints
     FROM sends WHERE campaign_id = $1`,
    [campaignId],
  );
}

// Quarantines the inbox that caused the problem: the one with the most bounces, or with the most spam complaints
// when complaints triggered the pause.
async function quarantineWorstInbox(campaignId, reason, cause = 'bounced') {
  const col = cause === 'complaint' ? 'complaint' : 'bounced';
  const worst = await db().one(
    `SELECT i.inbox_id, i.email_address, count(*) FILTER (WHERE s.${col})::int AS hits, count(*)::int AS sends
     FROM sends s JOIN inboxes i ON i.inbox_id = s.inbox_id WHERE s.campaign_id = $1
     GROUP BY i.inbox_id, i.email_address ORDER BY count(*) FILTER (WHERE s.${col}) DESC, count(*) DESC LIMIT 1`,
    [campaignId],
  );
  if (!worst || !worst.hits) return null;
  await db().query(
    `UPDATE inboxes SET warmup_stage = 'paused', state = 'paused', quarantine_reason = $2, last_state_change_at = now() WHERE inbox_id = $1`,
    [worst.inbox_id, reason],
  );
  const what = col === 'complaint' ? 'spam complaints' : 'bounces';
  await audit.log({ campaignId, entityType: 'inbox', entityId: worst.inbox_id, action: 'inbox_quarantined', prompt: `${worst.email_address}: ${worst.hits} ${what} in ${worst.sends} sends`, response: reason, model: 'deliverability-v1' });
  return worst.email_address;
}

async function evaluateCampaign(campaignId) {
  const s = await settings.all();
  const st = await stats(campaignId);
  const out = { ...st, bounceRate: st.sends ? st.bounces / st.sends : 0, complaintRate: st.sends ? st.complaints / st.sends : 0, paused: false };
  const c = await pipeline.getCampaign(campaignId);
  if (!c || c.status !== 'running' || c.stage !== 'sending') return out;
  let reason = null;
  let cause = 'bounced';
  if (st.sends >= s.min_sample_sends) {
    if (out.bounceRate > s.bounce_pause_rate) reason = `Bounce rate is ${(out.bounceRate * 100).toFixed(1)}% (${st.bounces} of ${st.sends} emails), above the ${(s.bounce_pause_rate * 100).toFixed(0)}% limit.`;
    else if (out.complaintRate > s.complaint_pause_rate) {
      cause = 'complaint';
      reason = `Spam complaint rate is ${(out.complaintRate * 100).toFixed(2)}% (${st.complaints} of ${st.sends} emails), above the ${(s.complaint_pause_rate * 100).toFixed(1)}% limit.`;
    }
  }
  if (reason) {
    const inbox = await quarantineWorstInbox(campaignId, `${reason} Check SPF, DKIM and DMARC and warm up again before resuming.`, cause);
    await pipeline.pauseCampaign(campaignId, `${reason}${inbox ? ` Inbox ${inbox} was quarantined.` : ''} Run the deliverability checklist before resuming.`, null, true);
    out.paused = true;
    return out;
  }
  // every allocated inbox quarantined by its own 7-day check: nothing can be sent, so the campaign pauses and the
  // owner is told why instead of the campaign looking active while it sends nothing (DEF-16)
  const inb = await db().one(`SELECT count(*)::int AS total, count(*) FILTER (WHERE state = 'active' AND warmup_stage <> 'paused')::int AS usable FROM inboxes WHERE campaign_id = $1`, [campaignId]);
  if (inb.total > 0 && inb.usable === 0) {
    const many = inb.total > 1;
    await pipeline.pauseCampaign(campaignId, `All ${inb.total} sending inbox${many ? 'es' : ''} of this campaign ${many ? 'are' : 'is'} quarantined after high bounce or complaint rates (campaign bounce rate ${(out.bounceRate * 100).toFixed(1)}%). Fix the inboxes on the Inboxes page, or add new ones, before resuming.`, null, true);
    out.paused = true;
  }
  return out;
}

// Health banner for the dashboard.
async function banner(campaign) {
  const s = await settings.all();
  const st = await stats(campaign.campaign_id);
  const bounceRate = st.sends ? st.bounces / st.sends : 0;
  const inboxes = await db().query('SELECT warmup_stage, state, email_address FROM inboxes WHERE campaign_id = $1', [campaign.campaign_id]);
  const messages = [];
  let level = 'ok';
  if (campaign.status === 'paused') { level = 'critical'; messages.push(campaign.paused_reason || 'Campaign is paused.'); }
  if (st.sends >= s.min_sample_sends && bounceRate > 0.03 && bounceRate <= s.bounce_pause_rate) { level = level === 'critical' ? level : 'warning'; messages.push(`Bounce rate ${(bounceRate * 100).toFixed(1)}% is close to the ${(s.bounce_pause_rate * 100).toFixed(0)}% pause limit.`); }
  const throttled = inboxes.filter((i) => i.warmup_stage === 'throttled');
  const paused = inboxes.filter((i) => i.warmup_stage === 'paused');
  if (throttled.length) { level = level === 'critical' ? level : 'warning'; messages.push(`${throttled.length} inbox(es) throttled: ${throttled.map((i) => i.email_address).join(', ')}.`); }
  if (paused.length) { level = level === 'critical' ? level : 'warning'; messages.push(`${paused.length} inbox(es) quarantined: ${paused.map((i) => i.email_address).join(', ')}.`); }
  if (!messages.length) messages.push(st.sends ? `Deliverability looks healthy: ${(bounceRate * 100).toFixed(1)}% bounces across ${st.sends} emails.` : 'No emails sent yet.');
  return { level, messages, bounceRate, sends: st.sends };
}

module.exports = { evaluateCampaign, banner, stats };
