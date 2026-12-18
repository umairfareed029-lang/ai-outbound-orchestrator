'use strict';
// Notifications: always stored in-app; interested replies and critical alerts are also sent by
// email (to users who allow it) and to Slack when connected.
const { db } = require('../db');
const mailer = require('./mailer');

const EXTERNAL_KINDS = new Set(['interested_reply']);

async function recipients(campaignId, level) {
  const users = await db().query('SELECT user_id, email, name, role, notify_email FROM users WHERE is_active');
  if (!campaignId) return users.filter((u) => u.role === 'admin' || level === 'critical');
  const c = await db().one('SELECT owner_id FROM campaigns WHERE campaign_id = $1', [campaignId]);
  return users.filter((u) => (c && u.user_id === c.owner_id) || (level === 'critical' && u.role === 'admin'));
}

async function notify({ level = 'info', kind, title, body = '', campaignId = null, link = null, dedupeKey = null }) {
  const users = await recipients(campaignId, level);
  const created = [];
  for (const u of users) {
    const key = dedupeKey ? `${dedupeKey}:${u.user_id}` : null;
    const rows = await db().query(
      `INSERT INTO notifications(user_id, campaign_id, level, kind, title, body, link, dedupe_key)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (dedupe_key) DO NOTHING RETURNING notification_id`,
      [u.user_id, campaignId, level, kind, title.slice(0, 200), body, link, key],
    );
    if (!rows.length) continue; // already notified
    created.push(rows[0].notification_id);
    if (level === 'critical' || EXTERNAL_KINDS.has(kind)) {
      const delivered = {};
      if (u.notify_email) {
        try { delivered.email = (await mailer.send({ to: u.email, subject: `[AI-OBO] ${title}`, text: `${body}\n\nOpen the console: ${link || '/'}` })).channel; } catch (e) { delivered.email_error = e.message; }
      }
      await db().query('UPDATE notifications SET delivered = $2::jsonb WHERE notification_id = $1', [rows[0].notification_id, JSON.stringify(delivered)]);
    }
  }
  if (created.length && (level === 'critical' || EXTERNAL_KINDS.has(kind))) {
    try { await mailer.slack(`*${title}*\n${body}`); } catch { /* Slack is best effort */ }
  }
  return created;
}

module.exports = { notify };
