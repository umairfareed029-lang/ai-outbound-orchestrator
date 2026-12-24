'use strict';
// Central configuration. Values come from environment variables or a local .env file.
// Secrets that are not supplied are generated once and kept in DATA_DIR/secrets.json (mode 600).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');

function loadEnvFile() {
  const file = path.join(ROOT, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
loadEnvFile();

const env = process.env;
const dataDir = path.resolve(ROOT, env.DATA_DIR || 'data');

let secretsCache = null;
function getSecrets() {
  if (secretsCache) return secretsCache;
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'secrets.json');
  let stored = {};
  if (fs.existsSync(file)) stored = JSON.parse(fs.readFileSync(file, 'utf8'));
  let changed = false;
  if (!stored.jwtSecret) { stored.jwtSecret = crypto.randomBytes(48).toString('base64'); changed = true; }
  if (!stored.masterKey) { stored.masterKey = crypto.randomBytes(32).toString('base64'); changed = true; }
  if (!stored.webhookToken) { stored.webhookToken = crypto.randomBytes(24).toString('hex'); changed = true; }
  if (changed) fs.writeFileSync(file, JSON.stringify(stored, null, 2), { mode: 0o600 });
  secretsCache = {
    jwtSecret: env.JWT_SECRET || stored.jwtSecret,
    masterKey: Buffer.from(env.APP_ENCRYPTION_KEY || stored.masterKey, 'base64'),
    webhookToken: env.WEBHOOK_TOKEN || stored.webhookToken,
  };
  if (secretsCache.masterKey.length !== 32) throw new Error('APP_ENCRYPTION_KEY must be 32 bytes, base64 encoded');
  return secretsCache;
}

module.exports = {
  ROOT,
  dataDir,
  port: Number(env.PORT || 4000),
  host: env.HOST || '127.0.0.1',
  databaseUrl: env.DATABASE_URL || '',
  bcryptRounds: Number(env.BCRYPT_ROUNDS || 12),
  jwtTtl: env.JWT_TTL || '8h',
  jobPollMs: Number(env.JOB_POLL_MS || 500),
  seedDemo: env.SEED_DEMO === '1',
  quiet: env.QUIET === '1',
  publicUrl: env.PUBLIC_URL || '',
  appVersion: '1.1.0',
  getSecrets,
};
