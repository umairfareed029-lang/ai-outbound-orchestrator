'use strict';
// Compliance: suppression list (unsubscribes, complaints, hard bounces), GDPR erasure and retention.
const { db } = require('../db');
const { sha256 } = require('../utils/crypto');
const audit = require('./audit');
const storage = require('./storage');
const settings = require('./settings');

const hashOf = (email) => sha256(String(email || '').trim().toLowerCase());

async function suppress(email, reason, source, tx) {
  if (!email) return;
  await (tx || db()).query(
    `INSERT INTO suppression_list(email_hash, email, reason, source) VALUES ($1,$2,$3,$4)
     ON CONFLICT (email_hash) DO NOTHING`,
    [hashOf(email), reason === 'gdpr_erasure' ? null : String(email).toLowerCase(), reason, source || null],
  );
}

async function isSuppressed(email, tx) {
  if (!email) return false;
  return Boolean(await (tx || db()).one('SELECT 1 FROM suppression_list WHERE email_hash = $1', [hashOf(email)]));
}

async function suppressedSet(emails) {
  const hashes = emails.filter(Boolean).map(hashOf);
  if (!hashes.length) return new Set();
  const rows = await db().query('SELECT email_hash FROM suppression_list WHERE email_hash = ANY($1::text[])', [hashes]);
  return new Set(rows.map((r) => r.email_hash));
}

// Right to erasure: removes every lead record for the address (with its copy, replies, sends and
// audit entries) and keeps only a one-way hash so the person is never imported again.
async function erase(email, actorId) {
  const e = String(email || '').trim().toLowerCase();
  return db().tx(async (tx) => {
    const leads = await tx.query('SELECT lead_id, campaign_id FROM leads WHERE lower(email) = $1', [e]);
    const ids = leads.map((l) => l.lead_id);
    if (ids.length) {
      await tx.query('DELETE FROM audit_logs WHERE entity_id = ANY($1::uuid[])', [ids]);
      await tx.query('DELETE FROM leads WHERE lead_id = ANY($1::uuid[])', [ids]);
    }
    await tx.query(`UPDATE suppression_list SET email = NULL, reason = 'gdpr_erasure' WHERE email_hash = $1`, [hashOf(e)]);
    await suppress(e, 'gdpr_erasure', 'erasure request', tx);
    const campaigns = [...new Set(leads.map((l) => l.campaign_id))];
    for (const c of campaigns) await tx.query('UPDATE campaigns SET lead_count = (SELECT count(*) FROM leads WHERE campaign_id = $1) WHERE campaign_id = $1', [c]);
    await audit.log({ entityType: 'compliance', action: 'gdpr_erasure', prompt: `Erasure request for hash ${hashOf(e).slice(0, 16)}…`, response: `Deleted ${ids.length} lead record(s) in ${campaigns.length} campaign(s); address kept only as a hash on the suppression list.`, actorId }, tx);
    return { leadsDeleted: ids.length, campaigns: campaigns.length };
  });
}

async function runRetention() {
  const days = await settings.get('retention_days');
  const files = await storage.purgeOlderThan(days);
  const hooks = await db().query(`UPDATE webhook_events SET payload = NULL WHERE payload IS NOT NULL AND received_at < now() - ($1::int * interval '1 day') RETURNING event_id`, [days]);
  return { filesPurged: files, webhookPayloadsCleared: hooks.length, days };
}

module.exports = { suppress, isSuppressed, suppressedSet, erase, runRetention, hashOf };
