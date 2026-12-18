'use strict';
// Campaign and workspace metrics for the dashboards (SDD screen 3.3.2, engine doc section 9).
const { db } = require('../db');
const allocation = require('./allocation');
const settings = require('./settings');
const clock = require('./clock');
const deliverability = require('./deliverability');

const pct = (a, b) => (b ? Number((a / b).toFixed(4)) : 0);

async function campaign(c) {
  const id = c.campaign_id;
  const leads = await db().one(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE verification_status = 'valid')::int AS valid,
            count(*) FILTER (WHERE verification_status = 'risky')::int AS risky,
            count(*) FILTER (WHERE verification_status = 'invalid')::int AS invalid,
            count(*) FILTER (WHERE verification_status IS NULL AND email IS NOT NULL)::int AS unverified,
            count(*) FILTER (WHERE status = 'bounced')::int AS bounced_leads,
            count(*) FILTER (WHERE status = 'unsubscribed')::int AS unsubscribed,
            count(*) FILTER (WHERE status IN ('uploaded','sent','replied','bounced','unsubscribed') AND external_lead_id IS NOT NULL)::int AS uploaded
     FROM leads WHERE campaign_id = $1`, [id]);
  const seq = await db().one(
    `SELECT count(*)::int AS total, count(*) FILTER (WHERE s.approved)::int AS approved, count(*) FILTER (WHERE s.grounded)::int AS grounded
     FROM email_sequences s JOIN leads l ON l.lead_id = s.lead_id WHERE l.campaign_id = $1`, [id]);
  const sends = await db().one(
    `SELECT count(*)::int AS sent, count(DISTINCT lead_id)::int AS contacted, count(*) FILTER (WHERE bounced)::int AS bounced, count(*) FILTER (WHERE complaint)::int AS complaints
     FROM sends WHERE campaign_id = $1`, [id]);
  const rep = await db().one(
    `SELECT count(DISTINCT lead_id) FILTER (WHERE label <> 'ooo')::int AS replied_leads,
            count(*)::int AS replies,
            count(*) FILTER (WHERE COALESCE(final_label, label) = 'interested')::int AS interested,
            count(*) FILTER (WHERE review_status = 'pending')::int AS pending_review,
            count(*) FILTER (WHERE label = 'unknown')::int AS unknown
     FROM reply_events WHERE campaign_id = $1`, [id]);
  const byLabel = await db().query(`SELECT COALESCE(final_label, label) AS label, count(*)::int AS n FROM reply_events WHERE campaign_id = $1 GROUP BY 1 ORDER BY 2 DESC`, [id]);
  const li = await db().one(`SELECT count(*) FILTER (WHERE status = 'sent')::int AS sent, count(*) FILTER (WHERE status = 'queued')::int AS queued, count(*) FILTER (WHERE status IN ('failed','skipped'))::int AS other FROM linkedin_touches WHERE campaign_id = $1`, [id]);
  const daily = await db().query(
    `SELECT to_char(date_trunc('day', sent_at), 'YYYY-MM-DD') AS day, count(*)::int AS sent, count(*) FILTER (WHERE bounced)::int AS bounced
     FROM sends WHERE campaign_id = $1 GROUP BY 1 ORDER BY 1`, [id]);
  const dailyReplies = await db().query(
    `SELECT to_char(date_trunc('day', received_at), 'YYYY-MM-DD') AS day, count(*)::int AS replies FROM reply_events WHERE campaign_id = $1 GROUP BY 1 ORDER BY 1`, [id]);
  const verifiedTotal = leads.valid + leads.risky + leads.invalid;
  return {
    leads: { ...leads, verifiedPct: pct(leads.valid, verifiedTotal) },
    sequences: seq,
    emails: { ...sends, bounceRate: pct(sends.bounced, sends.sent), complaintRate: pct(sends.complaints, sends.sent) },
    replies: { ...rep, replyRate: pct(rep.replied_leads, sends.contacted), byLabel },
    linkedin: li,
    daily: daily.map((d) => ({ ...d, replies: (dailyReplies.find((r) => r.day === d.day) || {}).replies || 0 })),
  };
}

async function inboxHealth(c) {
  const s = await settings.all();
  const now = await clock.now(c.provider_mode);
  const today = now.toISOString().slice(0, 10);
  const rows = await db().query(
    `SELECT i.*, (SELECT count(*)::int FROM sends x WHERE x.inbox_id = i.inbox_id AND x.campaign_id = $1) AS campaign_sends,
            (SELECT count(*)::int FROM sends x WHERE x.inbox_id = i.inbox_id AND x.campaign_id = $1 AND x.bounced) AS campaign_bounces
     FROM inboxes i WHERE i.campaign_id = $1 OR i.inbox_id IN (SELECT DISTINCT inbox_id FROM sends WHERE campaign_id = $1 AND inbox_id IS NOT NULL)
     ORDER BY i.warmup_started_at`, [c.campaign_id]);
  return rows.map((i) => ({
    inbox_id: i.inbox_id, email_address: i.email_address, warmup_stage: i.warmup_stage, state: i.state, reputation: i.reputation,
    daily_limit: i.daily_limit, today_limit: allocation.effectiveLimit(i, now, s), sent_today: i.sent_today_date === today ? i.sent_today : 0,
    age_days: allocation.ageDays(i, now), campaign_sends: i.campaign_sends, campaign_bounces: i.campaign_bounces, quarantine_reason: i.quarantine_reason,
  }));
}

async function recentInterested(c, limit = 5) {
  return db().query(
    `SELECT r.reply_id, r.raw_text, r.confidence, r.review_status, r.received_at, l.first_name, l.last_name, l.company_name
     FROM reply_events r JOIN leads l ON l.lead_id = r.lead_id
     WHERE r.campaign_id = $1 AND COALESCE(r.final_label, r.label) = 'interested' ORDER BY r.received_at DESC LIMIT $2`, [c.campaign_id, limit]);
}

async function dashboard(c) {
  return {
    metrics: await campaign(c),
    banner: await deliverability.banner(c),
    inboxes: await inboxHealth(c),
    interested: await recentInterested(c),
    clock: (await clock.now(c.provider_mode)).toISOString(),
  };
}

async function overview(user) {
  const own = user.role === 'admin' ? '' : 'WHERE owner_id = $1';
  const params = user.role === 'admin' ? [] : [user.user_id];
  const c = await db().one(`SELECT count(*)::int AS campaigns, count(*) FILTER (WHERE status = 'running')::int AS running FROM campaigns ${own}`, params);
  const scope = user.role === 'admin' ? 'TRUE' : 'c.owner_id = $1';
  const r = await db().one(`SELECT count(*) FILTER (WHERE r.review_status = 'pending')::int AS pending FROM reply_events r JOIN campaigns c ON c.campaign_id = r.campaign_id WHERE ${scope}`, params);
  const n = await db().one('SELECT count(*)::int AS unread FROM notifications WHERE user_id = $1 AND read_at IS NULL', [user.user_id]);
  return { ...c, pendingReplies: r.pending, unreadNotifications: n.unread };
}

module.exports = { campaign, inboxHealth, recentInterested, dashboard, overview };
