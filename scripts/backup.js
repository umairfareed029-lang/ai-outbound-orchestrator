'use strict';
// Backup: copies the database, the encryption secrets and the stored CSV files into
// DATA_DIR/backups/<timestamp>/. Stop the app first (the embedded database allows one process).
// With DATABASE_URL set, the PostgreSQL server is dumped with pg_dump instead.
// Usage: node scripts/backup.js
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const config = require('../server/config');

async function backup({ quiet = false } = {}) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(config.dataDir, 'backups', stamp);
  fs.mkdirSync(dir, { recursive: true });
  if (config.databaseUrl) {
    execFileSync('pg_dump', ['--format=custom', '--no-owner', '--file', path.join(dir, 'database.dump'), config.databaseUrl], { stdio: 'inherit' });
  } else {
    const dbm = require('../server/db');
    const db = await dbm.init();
    const blob = await db.dumpDataDir();
    fs.writeFileSync(path.join(dir, 'pgdata.tar.gz'), Buffer.from(await blob.arrayBuffer()));
    await dbm.close();
  }
  const secrets = path.join(config.dataDir, 'secrets.json');
  if (fs.existsSync(secrets)) fs.copyFileSync(secrets, path.join(dir, 'secrets.json'));
  const objects = path.join(config.dataDir, 'objects');
  if (fs.existsSync(objects)) fs.cpSync(objects, path.join(dir, 'objects'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ created_at: new Date().toISOString(), version: config.appVersion, database: config.databaseUrl ? 'postgres' : 'pglite' }, null, 2));
  if (!quiet) console.log(`Backup written to ${dir}\nKeep it private: secrets.json holds the key that decrypts the provider credentials.`);
  return dir;
}

if (require.main === module) backup().catch((e) => { console.error(e); process.exit(1); });
module.exports = { backup };
