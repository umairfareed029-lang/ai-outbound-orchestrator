'use strict';
// Processes Instantly webhook events (live) and the identical events produced by the sandbox sender.
// Every event is stored once (deduplicated by event id) before it is applied.
const { db } = require('../db');
const { sha256 } = require('../utils/crypto');
const compliance = require('./compliance');
const replies = require('./replies');
const linkedin = require('./linkedin');
const audit = require('./audit');
const clock = require('./clock');

async function recordSend(campaign, lead, p) {
  const step = Number(p.step) || lead.current_step + 1;
  const inbox = p.email_account ? await db().one('SELECT * FROM inboxes WHERE email_address = $1', [String(p.email_account).toLowerCase()]) : null;
  const sentAt = p.timestamp ? new Date(p.timestamp) : await clock.now(campaign.provider_mode);
  const ins = await db().query(
    `INSERT INTO sends(campaign_id, lead_id, inbox_id, step, subject, external_email_id, sent_at) VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT DO NOTHING RETURNING send_id`,
    [campaign.campaign_id, lead.lead_id, inbox ? inbox.inbox_id : null, step, (p.email_subject || '').slice(0, 200) || null, p.email_id || null, sentAt.toISOString()],
  );
  if (!ins.length) return 'duplicate send';
  const gaps = (campaign.cadence_config && campaign.cadence_config.gaps) || [];
  // follow-ups are due a whole number of days after the day the email went out
  const dayStart = Date.UTC(sentAt.getUTCFullYear(), sentAt.getUTCMonth(), sentAt.getUTCDate());
  const nextDue = step <= gaps.length ? new Date(dayStart + gaps[step - 1] * 86400000).toISOString() : null;
  await db().query(
    `UPDATE leads SET status = CASE WHEN status IN ('pending','uploaded','sent') THEN 'sent' ELSE status END, current_step = GREATEST(current_step, $2),
       last_sent_at = $3, next_due_at = CASE WHEN status IN ('replied','bounced','unsubscribed') THEN NULL ELSE $4::timestamptz END, inbox_id = COALESCE($5, inbox_id)
     WHERE lead_id = $1`,
    [lead.lead_id, step, sentAt.toISOString(), nextDue, inbox ? inbox.inbox_id : null],
  );
  if (inbox) {
    const day = sentAt.toISOString().slice(0, 10);
    await db().query(
      `UPDATE inboxes SET sent_today = CASE WHEN sent_today_date = $2::date THEN sent_today + 1 ELSE 1 END, sent_today_date = $2::date WHERE inbox_id = $1`,
      [inbox.inbox_id, day],
    );
  }
  if (step === 1) await linkedin.queueTouch(campaign, lead, sentAt);
  return `send step ${step}`;
}

// The bounce is matched to the sent email with the same id; if the provider sends another id, the lead's latest
// email is marked instead (DEF-15).
async function recordBounce(campaign, lead, p) {
  const bouncedAt = p.timestamp ? new Date(p.timestamp) : await clock.now(campaign.provider_mode);
  await db().query(
    `UPDATE sends SET bounced = true, bounce_type = $2, bounced_at = $3 WHERE send_id = (
       SELECT send_id FROM sends WHERE lead_id = $1 ORDER BY (external_email_id = $4::text) DESC NULLS LAST, step DESC LIMIT 1)`,
    [lead.lead_id, p.bounce_type || 'unknown', bouncedAt.toISOString(), p.email_id || null],
  );
  await db().query(`UPDATE leads SET status = 'bounced', next_due_at = NULL WHERE lead_id = $1`, [lead.lead_id]);
  if (p.bounce_type !== 'soft') await compliance.suppress(lead.email, 'hard_bounce', `campaign ${campaign.campaign_id}`);
  return 'bounce';
}

async function processInstantlyEvent(p) {
  const type = String(p.event_type || 'unknown');
  const eventId = String(p.event_id || sha256(JSON.stringify([type, p.campaign_id, p.lead_email, p.timestamp, p.email_id, p.step, p.reply_text || p.reply_text_snippet || ''])));
  const campaign = p.campaign_id ? await db().one('SELECT * FROM campaigns WHERE external_campaign_id = $1', [String(p.campaign_id)]) : null;
  const ins = await db().query(
    `INSERT INTO webhook_events(event_id, event_type, campaign_id, payload) VALUES ($1,$2,$3,$4::jsonb) ON CONFLICT (event_id) DO NOTHING RETURNING event_id`,
    [eventId.slice(0, 128), type.slice(0, 60), campaign ? campaign.campaign_id : null, JSON.stringify(p)],
  );
  if (!ins.length) return { duplicate: true, eventId };
  let outcome = 'ignored';
  try {
    if (!campaign) outcome = 'unknown campaign';
    else {
      const lead = p.lead_email ? await db().one('SELECT * FROM leads WHERE campaign_id = $1 AND lower(email) = lower($2)', [campaign.campaign_id, p.lead_email]) : null;
      if (!lead) outcome = 'unknown lead';
      else if (type === 'email_sent') outcome = await recordSend(campaign, lead, p);
      else if (type === 'email_bounced') outcome = await recordBounce(campaign, lead, p);
      else if (type === 'reply_received' || type === 'auto_reply_received') {
        const reply = await replies.ingest({
          campaign, lead, text: String(p.reply_text || p.reply_text_snippet || '').slice(0, 20000), subject: p.reply_subject,
          externalEventId: eventId.slice(0, 128), externalEmailId: p.email_id, emailAccount: p.email_account, receivedAt: p.timestamp,
        });
        outcome = reply ? `reply ${reply.label}` : 'duplicate reply';
      } else if (type === 'lead_unsubscribed') {
        await compliance.suppress(lead.email, 'unsubscribe', 'instantly webhook');
        await db().query(`UPDATE leads SET status = 'unsubscribed', next_due_at = NULL WHERE lead_id = $1`, [lead.lead_id]);
        outcome = 'unsubscribed';
      }
    }
  } catch (e) {
    outcome = `error: ${e.message}`.slice(0, 200);
    await audit.log({ campaignId: campaign ? campaign.campaign_id : null, entityType: 'webhook', action: 'webhook_error', prompt: JSON.stringify(p).slice(0, 2000), response: e.stack || e.message });
  }
  await db().query('UPDATE webhook_events SET outcome = $2 WHERE event_id = $1', [eventId.slice(0, 128), outcome.slice(0, 200)]);
  return { eventId, outcome };
}

module.exports = { processInstantlyEvent, recordSend, recordBounce };
