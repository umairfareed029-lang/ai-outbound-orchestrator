'use strict';
// Provider credentials and connector selection. Each provider runs in "sandbox" mode until an
// administrator saves a credential and switches it to "live". Secrets are AES-256-GCM encrypted.
const { db } = require('../db');
const { encrypt, decrypt, mask } = require('../utils/crypto');
const { badRequest, ProviderError } = require('../utils/errors');
const sandbox = require('../sandbox/providers');

const CATALOG = {
  research: { label: 'Claude research', purpose: 'Finds leads on the web with Claude web search and free public sources', secretLabel: 'Anthropic API key',
    defaults: { baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-5-5', leadsPerBatch: 10, searchesPerBatch: 8, fetchesPerBatch: 12 } },
  instantly: { label: 'Instantly.ai', purpose: 'Campaign creation, sending and reply webhooks', secretLabel: 'API key (v2)', defaults: { baseUrl: 'https://api.instantly.ai/api/v2' } },
  linkedin: { label: 'LinkedIn automation', purpose: 'Connection requests through your automation tool (HeyReach, Make, n8n)', secretLabel: 'Webhook URL', defaults: {} },
  llm: { label: 'Language model', purpose: 'ICP inference, copywriting and reply classification', secretLabel: 'API key', defaults: { kind: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' } },
  smtp: { label: 'Email (SMTP)', purpose: 'Owner alerts and password-reset emails', secretLabel: 'SMTP password', defaults: { host: '', port: 587, secure: false, user: '', from: '' } },
  slack: { label: 'Slack', purpose: 'Owner alerts in a Slack channel', secretLabel: 'Incoming webhook URL', defaults: {} },
};

async function row(name) {
  return db().one('SELECT * FROM providers WHERE provider = $1', [name]);
}

async function get(name) {
  if (!CATALOG[name]) throw badRequest(`Unknown provider ${name}`);
  const r = await row(name);
  return {
    name,
    mode: r ? r.mode : 'sandbox',
    secret: r && r.secret_enc ? decrypt(r.secret_enc) : null,
    config: { ...CATALOG[name].defaults, ...(r ? r.config : {}) },
    status: r ? r.status : 'not_connected',
  };
}

async function list() {
  const rows = await db().query('SELECT * FROM providers');
  const byName = Object.fromEntries(rows.map((r) => [r.provider, r]));
  return Object.entries(CATALOG).map(([name, meta]) => {
    const r = byName[name];
    const secret = r && r.secret_enc ? decrypt(r.secret_enc) : null;
    return {
      provider: name,
      ...meta,
      mode: r ? r.mode : 'sandbox',
      status: r ? r.status : 'not_connected',
      secret_hint: secret ? (name === 'linkedin' || name === 'slack' ? `${secret.slice(0, 24)}…` : mask(secret)) : '',
      has_secret: Boolean(secret),
      config: { ...meta.defaults, ...(r ? r.config : {}) },
      last_tested_at: r ? r.last_tested_at : null,
      last_error: r ? r.last_error : null,
    };
  });
}

async function save(name, { mode, secret, config }, userId) {
  if (!CATALOG[name]) throw badRequest('Unknown provider.');
  if (!['sandbox', 'live'].includes(mode)) throw badRequest('Mode must be sandbox or live.');
  const current = await row(name);
  const keepSecret = secret === undefined || secret === null || secret === '';
  const secretEnc = keepSecret ? (current ? current.secret_enc : null) : encrypt(String(secret).trim());
  const needsSecret = !(name === 'llm' && config && config.kind === 'openai_compatible') && name !== 'smtp';
  if (mode === 'live' && needsSecret && !secretEnc) throw badRequest(`${CATALOG[name].label} needs a ${CATALOG[name].secretLabel.toLowerCase()} before it can go live.`);
  const cfg = { ...(current ? current.config : {}), ...(config || {}) };
  await db().query(
    `INSERT INTO providers(provider, mode, secret_enc, config, status, updated_by, updated_at)
     VALUES ($1,$2,$3,$4::jsonb,'not_connected',$5,now())
     ON CONFLICT (provider) DO UPDATE SET mode = EXCLUDED.mode, secret_enc = EXCLUDED.secret_enc, config = EXCLUDED.config,
       status = CASE WHEN providers.secret_enc IS DISTINCT FROM EXCLUDED.secret_enc OR providers.mode <> EXCLUDED.mode THEN 'not_connected' ELSE providers.status END,
       updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [name, mode, secretEnc, JSON.stringify(cfg), userId || null],
  );
}

async function markTested(name, ok, error) {
  await db().query(
    `INSERT INTO providers(provider, status, last_tested_at, last_error) VALUES ($1,$2,now(),$3)
     ON CONFLICT (provider) DO UPDATE SET status = EXCLUDED.status, last_tested_at = now(), last_error = EXCLUDED.last_error`,
    [name, ok ? 'connected' : 'error', ok ? null : String(error).slice(0, 500)],
  );
}

// Returns the connector to use for a provider: live implementation when the provider is live,
// otherwise the sandbox implementation.
async function connector(name) {
  const p = await get(name);
  if (p.mode !== 'live') return sandbox[name];
  const live = require(`../connectors/${name}`);
  return live.create({ apiKey: p.secret, config: p.config });
}

// Connector for a campaign's own mode: a sandbox campaign always uses the sandbox connector, so fictional data never
// reaches a real account after a key is added; a live campaign refuses a provider that is still in sandbox mode (DEF-17).
async function connectorFor(name, mode) {
  if (mode !== 'live') return sandbox[name];
  const p = await get(name);
  if (p.mode !== 'live') {
    throw new ProviderError(CATALOG[name].label, 'still in sandbox mode, but this campaign runs live. Connect it on the Providers page.', { retryable: false, code: 'sandbox_in_live_campaign' });
  }
  return connector(name);
}

// Free email checker for a campaign: real DNS lookups for a live campaign, simulated ones for a sandbox campaign.
// It has no key, so it is not a provider on the Providers page.
function emailChecker(mode) {
  return mode === 'live' ? require('../connectors/emailcheck').create() : sandbox.emailcheck;
}

async function isLive(name) {
  return (await get(name)).mode === 'live';
}

module.exports = { CATALOG, get, list, save, markTested, connector, connectorFor, emailChecker, isLive };
