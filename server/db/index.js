'use strict';
// Database access layer. Uses a real PostgreSQL server when DATABASE_URL is set,
// otherwise an embedded PostgreSQL (PGlite) stored in DATA_DIR/pgdata, so the app runs with no install.
const fs = require('fs');
const path = require('path');
const config = require('../config');

let impl = null;

// Type parsers: numeric -> Number, bigint -> Number, date -> 'YYYY-MM-DD' string.
const NUMERIC = 1700;
const INT8 = 20;
const DATE = 1082;

function wrap(runQuery, kind) {
  const api = {
    kind,
    async query(sql, params = []) {
      return runQuery(sql, params);
    },
    async one(sql, params = []) {
      const rows = await runQuery(sql, params);
      return rows[0] || null;
    },
    async value(sql, params = []) {
      const row = await api.one(sql, params);
      return row ? Object.values(row)[0] : null;
    },
  };
  return api;
}

async function openPglite(dir) {
  const { PGlite } = require('@electric-sql/pglite');
  fs.mkdirSync(dir, { recursive: true });
  const pg = new PGlite(dir, {
    parsers: { [NUMERIC]: (v) => Number(v), [INT8]: (v) => Number(v), [DATE]: (v) => v },
  });
  await pg.waitReady;
  const base = wrap(async (sql, params) => (await pg.query(sql, params)).rows, 'pglite');
  base.tx = (fn) => pg.transaction(async (tx) => fn(wrap(async (sql, params) => (await tx.query(sql, params)).rows, 'pglite')));
  base.exec = (sql) => pg.exec(sql);
  base.close = () => pg.close();
  base.dumpDataDir = () => pg.dumpDataDir('gzip');
  base.raw = pg;
  return base;
}

async function openPg(url) {
  const { Pool, types } = require('pg');
  types.setTypeParser(NUMERIC, (v) => Number(v));
  types.setTypeParser(INT8, (v) => Number(v));
  types.setTypeParser(DATE, (v) => v);
  const pool = new Pool({ connectionString: url, max: 10 });
  await pool.query('select 1');
  const base = wrap(async (sql, params) => (await pool.query(sql, params)).rows, 'postgres');
  base.tx = async (fn) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(wrap(async (sql, params) => (await client.query(sql, params)).rows, 'postgres'));
      await client.query('COMMIT');
      return result;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  };
  base.exec = (sql) => pool.query(sql);
  base.close = () => pool.end();
  base.raw = pool;
  return base;
}

async function migrate(db) {
  await db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  const dir = path.join(__dirname, 'migrations');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const done = new Set((await db.query('SELECT version FROM schema_migrations')).map((r) => r.version));
  for (const f of files) {
    if (done.has(f)) continue;
    const sql = fs.readFileSync(path.join(dir, f), 'utf8');
    await db.tx(async (tx) => {
      // split on statement terminators that end a line (the migration files avoid semicolons inside strings)
      for (const stmt of sql.split(/;\s*$/m).map((s) => s.trim()).filter(Boolean)) await tx.query(stmt);
      await tx.query('INSERT INTO schema_migrations(version) VALUES ($1)', [f]);
    });
  }
}

async function init() {
  if (impl) return impl;
  impl = config.databaseUrl ? await openPg(config.databaseUrl) : await openPglite(path.join(config.dataDir, 'pgdata'));
  await migrate(impl);
  return impl;
}

function db() {
  if (!impl) throw new Error('Database not initialised');
  return impl;
}

async function close() {
  if (impl) { await impl.close(); impl = null; }
}

module.exports = { init, db, close, migrate };
