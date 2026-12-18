'use strict';
// LinkedIn touches: a connection request a few hours after the first email (engine doc, step 10),
// with a daily cap and an immediate back-off when the account is throttled (error case G).
const { db } = require('../db');
const providers = require('./providers');
const settings = require('./settings');
const audit = require('./audit');
const notifier = require('./notifier');

function note(lead, campaign) {
  const topic = campaign.icp_definition && campaign.icp_definition.pain_points && campaign.icp_definition.pain_points[0]
    ? campaign.icp_definition.pain_points[0].toLowerCase().replace(/\.$/, '') : 'your team';
  return `Hi ${lead.first_name}, I sent you a short email about ${topic}. Happy to connect here as well.`.slice(0, 300);
}

async function queueTouch(campaign, lead, firstSentAt, tx) {
  const q = tx || db();
  const hours = await settings.get('linkedin_delay_hours');
  const due = new Date(new Date(firstSentAt).getTime() + hours * 3600000);
  await q.query(
    `INSERT INTO linkedin_touches(lead_id, campaign_id, due_at, status, note) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (lead_id) DO NOTHING`,
    [lead.lead_id, campaign.campaign_id, due.toISOString(), lead.person_linkedin ? 'queued' : 'skipped', lead.person_linkedin ? note(lead, campaign) : 'No LinkedIn profile URL for this lead.'],
  );
}

async function processDue(now, mode) {
  const cap = await settings.get('linkedin_daily_cap');
  const campaigns = await db().query(`SELECT * FROM campaigns WHERE status = 'running' AND stage = 'sending' AND provider_mode = $1`, [mode]);
  const summary = { sent: 0, throttled: 0 };
  // sandbox campaigns always use the sandbox; live campaigns wait (touches stay queued) until LinkedIn is connected
  if (mode === 'live' && !(await providers.isLive('linkedin'))) return { ...summary, waiting: 'LinkedIn automation is not connected' };
  const connector = await providers.connectorFor('linkedin', mode);
  for (const c of campaigns) {
    const dayStart = new Date(now); dayStart.setUTCHours(0, 0, 0, 0);
    const sentToday = Number(await db().value(`SELECT count(*) FROM linkedin_touches WHERE campaign_id = $1 AND status = 'sent' AND sent_at >= $2`, [c.campaign_id, dayStart.toISOString()]));
    const room = Math.max(0, cap - sentToday);
    if (!room) continue;
    const due = await db().query(
      `SELECT t.*, l.first_name, l.last_name, l.title, l.company_name, l.person_linkedin, l.email, l.status AS lead_status
       FROM linkedin_touches t JOIN leads l ON l.lead_id = t.lead_id
       WHERE t.campaign_id = $1 AND t.status = 'queued' AND t.due_at <= $2 ORDER BY t.due_at LIMIT $3`,
      [c.campaign_id, new Date(now).toISOString(), room],
    );
    for (const t of due) {
      if (['bounced', 'unsubscribed'].includes(t.lead_status)) {
        await db().query(`UPDATE linkedin_touches SET status = 'skipped', last_error = 'lead bounced or unsubscribed' WHERE touch_id = $1`, [t.touch_id]);
        continue;
      }
      try {
        await connector.sendConnection({ touchId: t.touch_id, lead: t, note: t.note, campaignName: c.name });
        await db().query(`UPDATE linkedin_touches SET status = 'sent', sent_at = $2, attempts = attempts + 1, last_error = NULL WHERE touch_id = $1`, [t.touch_id, new Date(now).toISOString()]);
        summary.sent++;
      } catch (e) {
        summary.throttled++;
        const attempts = t.attempts + 1;
        if (attempts >= 5 || !e.retryable) {
          await db().query(`UPDATE linkedin_touches SET status = 'failed', attempts = $2, last_error = $3 WHERE touch_id = $1`, [t.touch_id, attempts, e.message]);
        }
        // back off the whole campaign for 24 hours after a throttle, then retry at a slower pace
        await db().query(
          `UPDATE linkedin_touches SET due_at = GREATEST(due_at, $2::timestamptz + interval '24 hours'), attempts = CASE WHEN touch_id = $3 THEN $4 ELSE attempts END, last_error = CASE WHEN touch_id = $3 THEN $5 ELSE last_error END
           WHERE campaign_id = $1 AND status = 'queued'`,
          [c.campaign_id, new Date(now).toISOString(), t.touch_id, attempts, e.message],
        );
        await audit.log({ campaignId: c.campaign_id, entityType: 'lead', entityId: t.lead_id, action: 'linkedin_backoff', prompt: `Connection request for ${t.first_name} ${t.last_name}`, response: `${e.message}. All queued LinkedIn touches for this campaign moved back 24 hours.` });
        await notifier.notify({ level: 'warning', kind: 'linkedin_throttled', campaignId: c.campaign_id, link: `/campaigns/${c.campaign_id}`, title: 'LinkedIn automation was throttled', body: 'Touches are paused for 24 hours. Consider lowering the daily cap in Settings.', dedupeKey: `li_throttle:${c.campaign_id}:${new Date(now).toISOString().slice(0, 10)}` });
        break;
      }
    }
  }
  return summary;
}

module.exports = { queueTouch, processDue, note };
