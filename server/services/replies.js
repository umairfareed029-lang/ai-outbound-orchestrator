'use strict';
// Reply handling: classification, owner alerts, suppression, and the human review step
// (Approve & Send / Mark Not Interested) from SDD screen 3.3.3.
const { db } = require('../db');
const replyAgent = require('../agents/replyAgent');
const settings = require('./settings');
const audit = require('./audit');
const notifier = require('./notifier');
const compliance = require('./compliance');
const providers = require('./providers');
const clock = require('./clock');
const { badRequest, conflict, notFound } = require('../utils/errors');

const NEEDS_REVIEW = new Set(['interested', 'follow_up_required', 'unknown']);

async function ingest({ campaign, lead, text, subject, externalEventId, externalEmailId, emailAccount, receivedAt }) {
  const cls = await replyAgent.classify(text);
  const threshold = await settings.get('reply_confidence_threshold');
  const sender = await settings.get('sender_name');
  const now = receivedAt ? new Date(receivedAt) : await clock.now(campaign.provider_mode);
  const review = NEEDS_REVIEW.has(cls.label) ? 'pending' : 'auto';
  const suggested = review === 'pending' ? await replyAgent.suggestReply({ label: cls.label, lead, replyText: text, sender, now }) : '';
  const rows = await db().query(
    `INSERT INTO reply_events(lead_id, campaign_id, raw_text, subject, from_email, label, confidence, reason, unsubscribe, complaint, classifier,
       review_status, final_label, suggested_reply, external_event_id, external_email_id, email_account, received_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
     ON CONFLICT (external_event_id) DO NOTHING RETURNING *`,
    [lead.lead_id, campaign.campaign_id, text, subject || null, lead.email, cls.label, cls.confidence, cls.reason || null, cls.unsubscribe, cls.complaint,
      cls.classifier, review, review === 'auto' ? cls.label : null, suggested || null, externalEventId || null, externalEmailId || null, emailAccount || null, now.toISOString()],
  );
  const reply = rows[0];
  if (!reply) return null; // duplicate webhook

  if (cls.label === 'ooo') {
    await db().query(`UPDATE leads SET reply_label = 'ooo' WHERE lead_id = $1`, [lead.lead_id]); // the sequence continues after an auto-reply
  } else {
    await db().query(`UPDATE leads SET status = 'replied', reply_label = $2, next_due_at = NULL WHERE lead_id = $1`, [lead.lead_id, cls.label === 'unknown' ? null : cls.label]);
  }
  if (cls.unsubscribe || cls.complaint) {
    await compliance.suppress(lead.email, cls.complaint ? 'complaint' : 'unsubscribe', `reply ${reply.reply_id}`);
    await db().query(`UPDATE leads SET status = 'unsubscribed', next_due_at = NULL WHERE lead_id = $1`, [lead.lead_id]);
  }
  if (cls.complaint) {
    await db().query(`UPDATE sends SET complaint = true WHERE send_id = (SELECT send_id FROM sends WHERE lead_id = $1 ORDER BY step DESC LIMIT 1)`, [lead.lead_id]);
  }
  await audit.log({
    campaignId: campaign.campaign_id, entityType: 'reply', entityId: reply.reply_id, action: 'reply_classification',
    prompt: cls.prompt, response: cls.raw, model: cls.model,
  });

  if (cls.label === 'interested' && cls.confidence >= threshold) {
    await notifier.notify({
      level: 'info', kind: 'interested_reply', campaignId: campaign.campaign_id, link: `/replies/${reply.reply_id}`,
      title: `Interested reply from ${lead.first_name} ${lead.last_name} (${lead.company_name || lead.email})`,
      body: `"${text.slice(0, 300)}"\nAI confidence ${Math.round(cls.confidence * 100)}%. Review and approve the suggested reply.`, dedupeKey: `interested:${reply.reply_id}`,
    });
    await db().query('UPDATE reply_events SET alerted = true WHERE reply_id = $1', [reply.reply_id]);
  } else if (review === 'pending') {
    await notifier.notify({
      level: 'info', kind: 'reply_needs_review', campaignId: campaign.campaign_id, link: `/replies/${reply.reply_id}`,
      title: `Reply from ${lead.first_name} ${lead.last_name} needs review`, body: `AI label: ${cls.label} (${Math.round(cls.confidence * 100)}%).`, dedupeKey: `review:${reply.reply_id}`,
    });
  }
  await checkUnknownRate(campaign);
  return reply;
}

async function checkUnknownRate(campaign) {
  const s = await settings.all();
  const r = await db().one(
    `SELECT count(*)::int AS n, count(*) FILTER (WHERE label = 'unknown')::int AS unknown FROM (SELECT label FROM reply_events WHERE campaign_id = $1 ORDER BY received_at DESC LIMIT 50) x`,
    [campaign.campaign_id],
  );
  if (r.n >= 10 && r.unknown / r.n > s.unknown_alert_rate) {
    await notifier.notify({ level: 'warning', kind: 'classifier_unknown', campaignId: campaign.campaign_id, link: '/replies', title: 'Most replies could not be classified', body: `${r.unknown} of the last ${r.n} replies are "unknown". Review them by hand and check the classifier settings.`, dedupeKey: `unknown_rate:${campaign.campaign_id}` });
  }
}

async function load(replyId) {
  const r = await db().one(
    `SELECT r.*, l.first_name, l.last_name, l.email, l.title, l.company_name, l.country, l.status AS lead_status, c.name AS campaign_name, c.owner_id, c.provider_mode
     FROM reply_events r JOIN leads l ON l.lead_id = r.lead_id JOIN campaigns c ON c.campaign_id = r.campaign_id WHERE r.reply_id = $1`,
    [replyId],
  );
  if (!r) throw notFound('Reply');
  return r;
}

async function approveAndSend(replyId, { label, text }, actor) {
  const r = await load(replyId);
  if (!replyAgent.LABELS.includes(label)) throw badRequest('Choose a label.');
  const body = String(text || '').trim();
  if (body.length < 10) throw badRequest('Write the follow-up message before sending (at least 10 characters).');
  if (body.length > 5000) throw badRequest('The follow-up message is too long (5000 characters maximum).');
  if (r.review_status === 'approved') throw conflict('A reply has already been sent for this message.');
  if (await compliance.isSuppressed(r.email)) throw conflict('This prospect has opted out. No message can be sent.');
  const camp = await db().one('SELECT provider_mode FROM campaigns WHERE campaign_id = $1', [r.campaign_id]);
  const instantly = await providers.connectorFor('instantly', camp.provider_mode);
  const subject = r.subject ? (/^re:/i.test(r.subject) ? r.subject : `Re: ${r.subject}`) : 'Re: our conversation';
  const sent = await instantly.reply({ eaccount: r.email_account, replyToUuid: r.external_email_id, subject, text: body });
  if (instantly.sandbox) {
    const fs = require('fs'); const path = require('path'); const config = require('../config');
    const dir = path.join(config.dataDir, 'outbox'); fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'prospect-replies.log'), `${new Date().toISOString()} to=${r.email} subject="${subject}"\n${body}\n---\n`);
  }
  await db().query(
    `UPDATE reply_events SET review_status = 'approved', final_label = $2, sent_reply = $3, reviewed_by = $4, reviewed_at = now() WHERE reply_id = $1`,
    [replyId, label, body, actor.user_id],
  );
  await db().query(`UPDATE leads SET reply_label = $2, status = CASE WHEN status = 'unsubscribed' THEN status ELSE 'replied' END WHERE lead_id = $1`, [r.lead_id, label]);
  await audit.log({ campaignId: r.campaign_id, entityType: 'reply', entityId: replyId, action: 'reply_sent', prompt: `AI label ${r.label} (${r.confidence}); operator label ${label}. Suggested:\n${r.suggested_reply || ''}`, response: `Sent (${sent.id}):\n${body}`, actorId: actor.user_id });
  return load(replyId);
}

async function markNotInterested(replyId, actor) {
  const r = await load(replyId);
  await db().query(`UPDATE reply_events SET review_status = 'closed', final_label = 'not_interested', reviewed_by = $2, reviewed_at = now() WHERE reply_id = $1`, [replyId, actor.user_id]);
  await db().query(`UPDATE leads SET reply_label = 'not_interested', status = CASE WHEN status = 'unsubscribed' THEN status ELSE 'replied' END, next_due_at = NULL WHERE lead_id = $1`, [r.lead_id]);
  await audit.log({ campaignId: r.campaign_id, entityType: 'reply', entityId: replyId, action: 'reply_closed', prompt: `AI label ${r.label} (${r.confidence})`, response: 'Operator marked the lead as not interested.', actorId: actor.user_id });
  return load(replyId);
}

async function overrideLabel(replyId, label, actor) {
  if (!replyAgent.LABELS.includes(label)) throw badRequest('Unknown label.');
  const r = await load(replyId);
  await db().query('UPDATE reply_events SET final_label = $2, reviewed_by = $3, reviewed_at = now() WHERE reply_id = $1', [replyId, label, actor.user_id]);
  if (label !== 'ooo') await db().query(`UPDATE leads SET reply_label = $2 WHERE lead_id = $1`, [r.lead_id, label]);
  await audit.log({ campaignId: r.campaign_id, entityType: 'reply', entityId: replyId, action: 'label_override', prompt: `AI label ${r.label} (${r.confidence})`, response: `Operator label ${label}`, actorId: actor.user_id });
  return load(replyId);
}

module.exports = { ingest, approveAndSend, markNotInterested, overrideLabel, load };
