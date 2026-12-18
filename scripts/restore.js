'use strict';
// Restore a backup made by scripts/backup.js. Stop the app first. The current database is moved
// aside to DATA_DIR/pgdata.before-restore-<timestamp> rather than deleted.
// Usage: node scripts/restore.js <backup folder>
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const config = require('../server/config');

async function restore(dir, { quiet = false } = {}) {
  if (!dir || !fs.existsSync(path.join(dir, 'manifest.json'))) throw new Error('Give the path of a backup folder (it contains manifest.json).');
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  if (manifest.database === 'postgres') {
    if (!config.databaseUrl) throw new Error('This backup is a PostgreSQL dump; set DATABASE_URL to restore it.');
    execFileSync('pg_restore', ['--clean', '--if-exists', '--no-owner', '--dbname', config.databaseUrl, path.join(dir, 'database.dump')], { stdio: 'inherit' });
  } else {
    const { PGlite } = require('@electric-sql/pglite');
    const target = path.join(config.dataDir, 'pgdata');
    if (fs.existsSync(target)) fs.renameSync(target, `${target}.before-restore-${Date.now()}`);
    const blob = new Blob([fs.readFileSync(path.join(dir, 'pgdata.tar.gz'))]);
    const pg = new PGlite(target, { loadDataDir: blob });
    await pg.waitReady;
    await pg.close();
  }
  if (fs.existsSync(path.join(dir, 'secrets.json'))) fs.copyFileSync(path.join(dir, 'secrets.json'), path.join(config.dataDir, 'secrets.json'));
  if (fs.existsSync(path.join(dir, 'objects'))) fs.cpSync(path.join(dir, 'objects'), path.join(config.dataDir, 'objects'), { recursive: true });
  if (!quiet) console.log(`Restored from ${dir}. Start the app again.`);
}

if (require.main === module) restore(process.argv[2]).catch((e) => { console.error(e.message); process.exit(1); });
module.exports = { restore };
