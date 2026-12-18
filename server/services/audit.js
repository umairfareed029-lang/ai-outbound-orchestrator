'use strict';
// Audit trail: every AI prompt/response and every automated decision is recorded (SDD 2.2.8).
const { db } = require('../db');

async function log({ campaignId = null, entityType, entityId = null, action, prompt, response, sourceUrl = null, model = null, actorId = null }, tx) {
  const q = tx || db();
  const text = (v) => (typeof v === 'string' ? v : JSON.stringify(v, null, 1));
  await q.query(
    `INSERT INTO audit_logs(campaign_id, entity_type, entity_id, action, prompt, response, source_url, model, actor_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [campaignId, entityType, entityId, action, text(prompt ?? ''), text(response ?? ''), sourceUrl ? String(sourceUrl).slice(0, 2048) : null, model, actorId],
  );
}

module.exports = { log };
