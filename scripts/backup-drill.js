'use strict';
// Backup and restore drill: loads the demo data, records row counts and a content checksum of
// every table, backs up, wipes the database, restores, and compares. Writes evidence/backup-restore.json.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { once } = require('events');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'aiobo-drill-'));
Object.assign(process.env, { QUIET: '1', BCRYPT_ROUNDS: '4', PORT: String(4100 + Math.floor(Math.random() * 500)) });
const config = require('../server/config');
const dbm = require('../server/db');

// opens the database without running migrations (used to show it is really empty after the wipe)
async function rawDb() {
  if (!config.databaseUrl) return dbm.init();
  const { Client } = require('pg');
  const c = new Client({ connectionString: config.databaseUrl });
  await c.connect();
  return { query: async (q) => { try { return (await c.query(q)).rows; } catch { return []; } }, close: () => c.end() };
}

const TABLES = ['users', 'campaigns', 'jobs', 'leads', 'email_sequences', 'inboxes', 'sends', 'reply_events', 'audit_logs', 'notifications', 'suppression_list', 'providers', 'settings', 'linkedin_touches', 'webhook_events', 'stored_files'];

async function snapshot(raw = false) {
  const db = raw ? await rawDb() : await dbm.init();
  const out = {};
  for (const t of TABLES) {
    const rows = await db.query(`SELECT * FROM ${t} ORDER BY 1`);
    out[t] = { rows: rows.length, sha256: crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex') };
  }
  if (raw && config.databaseUrl) await db.close(); else await dbm.close();
  return out;
}

async function main() {
  await dbm.init();
  const { createApp } = require('../server/app');
  const server = createApp().listen(config.port, '127.0.0.1');
  await once(server, 'listening');
  await require('./seed-demo').seed({ quiet: true });
  server.close();
  await require('../server/services/jobQueue').stop();
  await dbm.close();
  const before = await snapshot();
  const t0 = Date.now();
  const dir = await require('./backup').backup({ quiet: true });
  const backupMs = Date.now() - t0;
  const size = fs.statSync(path.join(dir, config.databaseUrl ? 'database.dump' : 'pgdata.tar.gz')).size;
  // simulate losing the database
  if (config.databaseUrl) {
    const db = await dbm.init();
    await db.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await dbm.close();
  } else fs.rmSync(path.join(config.dataDir, 'pgdata'), { recursive: true, force: true });
  const empty = await snapshot(true);
  const t1 = Date.now();
  await require('./restore').restore(dir, { quiet: true });
  const restoreMs = Date.now() - t1;
  const after = await snapshot();
  const identical = TABLES.every((t) => before[t].sha256 === after[t].sha256);
  const result = {
    generated_at: new Date().toISOString(),
    source_sha256: require('./checksum').sourceChecksum().sha256, database: config.databaseUrl ? 'PostgreSQL 16 server (pg_dump / pg_restore)' : 'PGlite (embedded)', backupMs, restoreMs, backupSizeKb: Math.round(size / 1024),
    identicalAfterRestore: identical, rowsAfterWipe: Object.values(empty).reduce((s, x) => s + x.rows, 0), tables: Object.fromEntries(TABLES.map((t) => [t, { before: before[t].rows, after: after[t].rows, match: before[t].sha256 === after[t].sha256 }])),
  };
  fs.writeFileSync(path.join(__dirname, '..', 'evidence', config.databaseUrl ? 'backup-restore-postgres.json' : 'backup-restore.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ backupMs, restoreMs, sizeKb: result.backupSizeKb, identical, rowsAfterWipe: result.rowsAfterWipe }));
  fs.rmSync(config.dataDir, { recursive: true, force: true });
}

main().catch((e) => { console.error(e); process.exit(1); });
