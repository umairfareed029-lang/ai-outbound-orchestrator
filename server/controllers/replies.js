'use strict';
const { db } = require('../db');
const v = require('../utils/validate');
const { forbidden } = require('../utils/errors');
const replies = require('../services/replies');
const metrics = require('../services/metrics');

async function check(req, reply) {
  if (req.user.role !== 'admin' && reply.owner_id !== req.user.user_id) throw forbidden('This reply belongs to another user\'s campaign.');
}

exports.list = async (req, res) => {
  const where = [];
  const vals = [];
  if (req.user.role !== 'admin') { vals.push(req.user.user_id); where.push(`c.owner_id = $${vals.length}`); }
  if (req.query.campaign_id) { vals.push(v.uuid(req.query.campaign_id, 'campaign id')); where.push(`r.campaign_id = $${vals.length}`); }
  if (req.query.review_status) { vals.push(v.oneOf(req.query.review_status, 'Review status', ['pending', 'approved', 'closed', 'auto'])); where.push(`r.review_status = $${vals.length}`); }
  if (req.query.label) { vals.push(String(req.query.label)); where.push(`COALESCE(r.final_label, r.label) = $${vals.length}`); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const page = v.int(req.query.page, 'Page', { min: 1, max: 100000, required: false, fallback: 1 });
  const total = Number(await db().value(`SELECT count(*) FROM reply_events r JOIN campaigns c ON c.campaign_id = r.campaign_id ${w}`, vals));
  const rows = await db().query(
    `SELECT r.reply_id, r.campaign_id, c.name AS campaign_name, r.label, r.final_label, r.confidence, r.review_status, r.unsubscribe, r.complaint, r.received_at,
            left(r.raw_text, 160) AS preview, l.first_name, l.last_name, l.company_name, l.email
     FROM reply_events r JOIN campaigns c ON c.campaign_id = r.campaign_id JOIN leads l ON l.lead_id = r.lead_id ${w}
     ORDER BY (r.review_status = 'pending') DESC, r.received_at DESC LIMIT 50 OFFSET ${(page - 1) * 50}`,
    vals,
  );
  res.json({ replies: rows, total, page, page_size: 50 });
};

exports.get = async (req, res) => {
  const r = await replies.load(v.uuid(req.params.id, 'reply id'));
  await check(req, r);
  const audit = await db().query(`SELECT action, prompt, response, model, created_at FROM audit_logs WHERE entity_id = $1 ORDER BY created_at`, [r.reply_id]);
  const seq = await db().one('SELECT subject, first_line, source_snippet, source_url FROM email_sequences WHERE lead_id = $1', [r.lead_id]);
  res.json({ reply: r, audit, sequence: seq });
};

exports.approve = async (req, res) => {
  const r = await replies.load(v.uuid(req.params.id, 'reply id'));
  await check(req, r);
  res.json({ reply: await replies.approveAndSend(r.reply_id, { label: req.body.label, text: req.body.reply_text }, req.user) });
};

exports.notInterested = async (req, res) => {
  const r = await replies.load(v.uuid(req.params.id, 'reply id'));
  await check(req, r);
  res.json({ reply: await replies.markNotInterested(r.reply_id, req.user) });
};

exports.label = async (req, res) => {
  const r = await replies.load(v.uuid(req.params.id, 'reply id'));
  await check(req, r);
  res.json({ reply: await replies.overrideLabel(r.reply_id, req.body.label, req.user) });
};

exports.overview = async (req, res) => res.json(await metrics.overview(req.user));
