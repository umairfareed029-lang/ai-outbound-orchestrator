'use strict';
// Sandbox versions of every external provider. They follow the same interface as the live
// connectors, return realistic data from the sandbox world, and can inject failures on demand
// (Settings > Sandbox) so that each recovery path in the engine document can be demonstrated.
const crypto = require('crypto');
const { ProviderError } = require('../utils/errors');
const { unit } = require('../utils/rng');
const settings = require('../services/settings');
const world = require('./world');
const apolloLive = require('../connectors/apollo');

const counters = new Map(); // per-process failure counters (e.g. "return 429 twice")
const failures = async () => (await settings.get('sandbox_failures')) || {};

async function maybeFail(key, provider, err) {
  const f = await failures();
  const v = f[key];
  if (!v) return;
  if (typeof v === 'number') {
    const used = counters.get(key) || 0;
    if (used >= v) return;
    counters.set(key, used + 1);
  }
  throw new ProviderError(provider, err.message, { status: err.status, retryable: err.retryable, code: err.code });
}

const apollo = {
  name: 'apollo',
  sandbox: true,
  buildSearch: apolloLive.buildSearch,
  searchLink: apolloLive.searchLink,
  async test() { return { ok: true, detail: 'Sandbox Apollo: fictional prospects, no credits used.' }; },
  async search({ icp, region, maxLeads, seed }) {
    await maybeFail('apollo_down', 'apollo', { message: 'HTTP 503: service unavailable (injected)', status: 503, retryable: true, code: 'http_error' });
    await maybeFail('apollo_rate_limit', 'apollo', { message: 'HTTP 429: rate limit exceeded (injected)', status: 429, retryable: true, code: 'rate_limited' });
    const link = apolloLive.searchLink(icp, region);
    return world.generateLeads({ icp, region, count: maxLeads, seed, source: 'apollo', searchLink: link });
  },
};

// AmpleLeads runs complete a few seconds after they start (they take 24-48 hours in real life).
const READY_AFTER_MS = 3000;
const ampleleads = {
  name: 'ampleleads',
  sandbox: true,
  async test() { return { ok: true, detail: 'Sandbox AmpleLeads: runs complete after a few seconds.' }; },
  async start({ count }) {
    await maybeFail('ampleleads_down', 'ampleleads', { message: 'HTTP 503: service unavailable (injected)', status: 503, retryable: true });
    return { runId: `sbx-run-${Date.now()}-${crypto.randomBytes(3).toString('hex')}-${count}` };
  },
  async status(runId) {
    const f = await failures();
    if (f.ampleleads_never_ready) return { status: 'processing', leadsExtracted: 0 };
    const started = Number(String(runId).split('-')[2]);
    return Date.now() - started >= READY_AFTER_MS ? { status: 'completed', leadsExtracted: Number(String(runId).split('-').pop()) } : { status: 'processing', leadsExtracted: 0 };
  },
  async results(runId, searchLink, limit, ctx) {
    return world.generateLeads({ icp: ctx.icp, region: ctx.region, count: limit, seed: ctx.seed, source: 'ampleleads', searchLink });
  },
};

// Verdict mix close to a typical B2B list: ~80% ok, ~10% catch-all/unknown, ~10% invalid/disposable.
const millionverifier = {
  name: 'millionverifier',
  sandbox: true,
  mapResult: require('../connectors/millionverifier').mapResult,
  async test() { return { ok: true, detail: 'Sandbox MillionVerifier: deterministic verdicts.' }; },
  async verify(email) {
    await maybeFail('verify_rate_limit', 'millionverifier', { message: 'HTTP 429 (injected)', status: 429, retryable: true });
    const f = await failures();
    const u = unit(`mv:${email}`);
    let result;
    if (f.verify_high_risky) result = u < 0.35 ? 'ok' : u < 0.85 ? 'catch_all' : u < 0.95 ? 'unknown' : 'invalid';
    else result = u < 0.8 ? 'ok' : u < 0.87 ? 'catch_all' : u < 0.9 ? 'unknown' : u < 0.97 ? 'invalid' : 'disposable';
    return { result, status: require('../connectors/millionverifier').mapResult(result), quality: result === 'ok' ? 'good' : 'risky', subresult: result };
  },
};

const instantly = {
  name: 'instantly',
  sandbox: true,
  campaignBody: require('../connectors/instantly').campaignBody,
  async test() { return { ok: true, detail: 'Sandbox Instantly: sending is simulated by the sandbox clock.' }; },
  async createCampaign() { return { id: `sbx-cmp-${crypto.randomUUID()}` }; },
  async addLeads(campaignId, items) {
    await maybeFail('instantly_fail_once', 'instantly', { message: 'HTTP 503: upstream timeout (injected)', status: 503, retryable: true });
    return { uploaded: items.length, created: items.map((x, index) => ({ id: `sbx-lead-${x.lead.lead_id}`, email: x.lead.email, index })), skipped: 0, inBlocklist: 0 };
  },
  async activate() { return { ok: true }; },
  async pause() { return { ok: true }; },
  async reply() { return { id: `sbx-reply-${crypto.randomUUID()}` }; },
  async createWebhook() { return { id: 'sbx-webhook' }; },
};

const linkedin = {
  name: 'linkedin',
  sandbox: true,
  async test() { return { ok: true, detail: 'Sandbox LinkedIn: connection requests are recorded, not sent.' }; },
  async sendConnection() {
    const f = await failures();
    if (f.linkedin_throttle) throw new ProviderError('linkedin', 'HTTP 429: action limit reached (injected)', { status: 429, retryable: true, code: 'rate_limited' });
    return { ok: true };
  },
};

function resetCounters() { counters.clear(); }

module.exports = { apollo, ampleleads, millionverifier, instantly, linkedin, resetCounters };
