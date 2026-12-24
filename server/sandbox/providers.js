'use strict';
// Sandbox versions of every external provider. They follow the same interface as the live
// connectors, return realistic data from the sandbox world, and can inject failures on demand
// (Settings > Sandbox) so that each recovery path in the engine document can be demonstrated.
const crypto = require('crypto');
const { ProviderError } = require('../utils/errors');
const { unit } = require('../utils/rng');
const settings = require('../services/settings');
const world = require('./world');
const emailRules = require('../connectors/emailRules');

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

// Claude research stand-in. Each campaign has one deterministic list of fictional prospects, with at most 2 people
// per company as in the live connector; batches are served as consecutive slices of it, so a re-run or a crash
// never produces different people.
const LIST_CACHE = new Map(); // seed -> leads (at most 2 per company)
const PER_COMPANY = 2;
function campaignList({ icp, region, seed, upTo }) {
  const have = LIST_CACHE.get(seed);
  if (have && have.length >= upTo) return have;
  let raw = Math.max(upTo * 2, 50);
  for (;;) {
    // the raw list for a larger count starts with the raw list for a smaller one, so the filtered list does too
    const perCompany = new Map();
    const leads = world.generateLeads({ icp, region, count: raw, seed, source: 'research' }).filter((l) => {
      const n = perCompany.get(l.company_website) || 0; // a company is its domain, as in the live connector
      perCompany.set(l.company_website, n + 1);
      return n < PER_COMPANY;
    });
    if (leads.length >= upTo || raw >= upTo * 16) {
      LIST_CACHE.set(seed, leads);
      if (LIST_CACHE.size > 8) LIST_CACHE.delete(LIST_CACHE.keys().next().value);
      return leads;
    }
    raw *= 2;
  }
}

const research = {
  name: 'research',
  sandbox: true,
  batchSize: 25,
  async test() { return { ok: true, detail: 'Sandbox research: fictional prospects, no web searches or tokens used.' }; },
  async findLeads({ icp, region, count, offset = 0, seed }) {
    await maybeFail('research_rate_limit', 'research', { message: 'HTTP 429: rate limit exceeded (injected)', status: 429, retryable: true, code: 'rate_limited' });
    await maybeFail('research_down', 'research', { message: 'HTTP 529: overloaded (injected)', status: 529, retryable: true, code: 'http_error' });
    const f = await failures();
    // "exhausted": the web only yields the first 10 matching people, then nothing new
    const limit = f.research_exhausted ? 10 : Infinity;
    const from = Math.min(offset, limit);
    const to = Math.min(offset + count, limit);
    const leads = to > from ? campaignList({ icp, region, seed, upTo: to }).slice(from, to) : [];
    return { leads, dropped: {}, searches: Math.ceil(count / 3), model: 'sandbox-research', prompt: `Find ${count} people matching the ICP in ${region}`, badOutput: false };
  },
};

// Free email checks in the sandbox: the same format, role, free-mail and disposable rules as live, with the DNS
// answer simulated (".example" domains have no real DNS); about 4% of domains cannot receive mail.
const emailcheck = {
  name: 'emailcheck',
  sandbox: true,
  async verify(email, { confidence } = {}) {
    const e = String(email || '').toLowerCase();
    const domain = e.split('@')[1] || '';
    const f = await failures();
    let mail = unit(`mx:${domain}`) < 0.04 ? 'none' : 'mx';
    // injected failure: DNS does not answer for most addresses, so they stay risky even after a second check
    if (f.verify_high_risky && unit(`dns:${e}`) < 0.6) mail = 'unknown';
    return emailRules.classify({ email: e, confidence, mail });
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

module.exports = { research, emailcheck, instantly, linkedin, resetCounters };
