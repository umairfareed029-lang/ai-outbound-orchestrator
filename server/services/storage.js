'use strict';
// Local object storage for lead CSV snapshots (raw and verified lists, exports). Files live in
// DATA_DIR/objects/<campaign>/ and are indexed in stored_files so the retention job can purge them.
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { db } = require('../db');
const { sha256 } = require('../utils/crypto');

async function save(campaignId, kind, content, rows) {
  const dir = path.join(config.dataDir, 'objects', campaignId);
  fs.mkdirSync(dir, { recursive: true });
  const name = `${kind}-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`;
  const file = path.join(dir, name);
  fs.writeFileSync(file, content);
  const rel = path.relative(config.dataDir, file);
  await db().query('INSERT INTO stored_files(campaign_id, kind, path, rows, sha256) VALUES ($1,$2,$3,$4,$5)', [campaignId, kind, rel, rows, sha256(content)]);
  return rel;
}

async function purgeOlderThan(days) {
  const old = await db().query(
    `SELECT file_id, path FROM stored_files WHERE purged_at IS NULL AND created_at < now() - ($1::int * interval '1 day')`,
    [days],
  );
  for (const f of old) {
    try { fs.unlinkSync(path.join(config.dataDir, f.path)); } catch { /* already gone */ }
    await db().query('UPDATE stored_files SET purged_at = now() WHERE file_id = $1', [f.file_id]);
  }
  return old.length;
}

module.exports = { save, purgeOlderThan };
