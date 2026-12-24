'use strict';
// Claude research connector (live). Finds leads on the open web with the Claude Messages API and Anthropic's
// server-side tools: web_search_20250305 (USD 10 per 1,000 searches plus tokens) and web_fetch_20250910 (token
// cost only), checked December 2026. Google's own search API is closed to new customers and ends on 1 January
// 2027, so web search runs through Claude instead.
//
// Nothing the model says is trusted on its own: a lead is kept only if the page that names the person was
// retrieved in the same request, and a fact is kept only if its sentence appears on a page that was fetched or
// cited. Email addresses are published ones, or are built from a company pattern seen on a retrieved page, or
// are marked "guessed".
const fs = require('fs');
const path = require('path');
const { request } = require('./http');
const { ProviderError } = require('../utils/errors');
const { longestCommonRun, numbersIn, wordCount } = require('../utils/text');
const rules = require('./emailRules');
const { sizeBucket } = require('./normalize');

const PROMPT_FILE = path.join(__dirname, '..', 'agents', 'prompts', 'research.v1.txt');
const COUNTRY_CODES = { 'United States': 'US', 'United Kingdom': 'GB', Canada: 'CA', Australia: 'AU', Germany: 'DE', 'United Arab Emirates': 'AE', Pakistan: 'PK' };
const MAX_CONTINUATIONS = 4; // pause_turn continuations per batch
const MIN_FACT_RUN = 8;      // a fact must share 8 consecutive words (or all its words) with the page it came from

let promptCache = null;
const systemPrompt = () => (promptCache = promptCache || fs.readFileSync(PROMPT_FILE, 'utf8'));

// Comparable form of a URL: host without www, path without trailing slash; scheme, query and fragment ignored.
function urlKey(u) {
  try {
    const x = new URL(String(u).trim());
    return `${x.hostname.replace(/^www\./, '').toLowerCase()}${x.pathname.replace(/\/+$/, '').toLowerCase()}`;
  } catch {
    return null;
  }
}

function userMessage({ icp, region, count, exclude }) {
  const brief = {
    product_sold_by_us: icp.product || '',
    target_industries: icp.target_industries && icp.target_industries.length ? icp.target_industries : [icp.industry].filter(Boolean),
    company_sizes: icp.company_size_buckets || [icp.company_size_bucket].filter(Boolean),
    buyer_roles: icp.buyer_roles || [],
    pain_points: icp.pain_points || [],
    region,
  };
  return [
    `Find ${count} people who match this ICP. Return fewer if you cannot find ${count} with evidence.`,
    `ICP: ${JSON.stringify(brief)}`,
    `Exclude these company domains (already found): ${exclude.length ? exclude.join(', ') : 'none'}`,
  ].join('\n');
}

function requestBody({ icp, region, count, exclude, cfg }) {
  const search = { type: 'web_search_20250305', name: 'web_search', max_uses: cfg.searchesPerBatch };
  const cc = COUNTRY_CODES[region];
  if (cc) search.user_location = { type: 'approximate', country: cc };
  return {
    model: cfg.model,
    max_tokens: 8000,
    system: systemPrompt(),
    messages: [{ role: 'user', content: userMessage({ icp, region, count, exclude }) }],
    tools: [search, { type: 'web_fetch_20250910', name: 'web_fetch', max_uses: cfg.fetchesPerBatch, max_content_tokens: 6000, citations: { enabled: true } }],
  };
}

// Collects what was really retrieved in the response: every search result URL, every fetched page (with its
// text) and every citation (with the cited text).
function evidence(blocks) {
  const seen = new Set();
  const pages = new Map(); // urlKey -> text
  const add = (u) => { const k = urlKey(u); if (k) seen.add(k); return k; };
  const addText = (u, t) => { const k = add(u); if (k && t) pages.set(k, `${pages.get(k) || ''}\n${t}`); };
  for (const b of blocks) {
    if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) for (const r of b.content) add(r.url);
    if (b.type === 'web_fetch_tool_result' && b.content && b.content.type === 'web_fetch_result') {
      const doc = b.content.content || {};
      const src = doc.source || {};
      addText(b.content.url, src.type === 'text' ? src.data : '');
    }
    if (b.type === 'text' && Array.isArray(b.citations)) for (const c of b.citations) if (c.url) addText(c.url, c.cited_text);
  }
  return { seen, pages };
}

function parseJsonObject(text) {
  const t = String(text || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  try { return JSON.parse(t); } catch { /* try the outermost braces */ }
  const s = t.indexOf('{');
  const e = t.lastIndexOf('}');
  if (s >= 0 && e > s) { try { return JSON.parse(t.slice(s, e + 1)); } catch { /* not JSON */ } }
  return null;
}

// The answer is the text written after the last tool call of the turn.
function finalAnswer(blocks) {
  let last = -1;
  blocks.forEach((b, i) => { if (b.type === 'server_tool_use' || /_tool_result$/.test(b.type)) last = i; });
  return blocks.slice(last + 1).filter((b) => b.type === 'text').map((b) => b.text).join('');
}

// Employee count from a number or text such as "about 120" or "50-200" (the first number is used).
function employeesOf(x) {
  if (typeof x === 'number') return x > 0 ? x : null;
  const m = String(x || '').replace(/(\d),(\d)/g, '$1$2').match(/\d+/);
  return m ? Number(m[0]) : null;
}

function factIsSupported(fact, sourceText) {
  if (!sourceText) return false;
  const n = wordCount(fact);
  const run = longestCommonRun(fact, sourceText).length;
  if (run < Math.min(MIN_FACT_RUN, n)) return false;
  const src = new Set(numbersIn(sourceText));
  return numbersIn(fact).every((x) => src.has(x));
}

// Turns the model's JSON into normalised leads, dropping anything without evidence. Exported for tests.
function toLeads(parsed, ev, { exclude = [] } = {}) {
  const out = [];
  const dropped = { unsourced_person: 0, bad_domain: 0, excluded: 0, unsupported_fact: 0, no_name: 0 };
  const skip = new Set(exclude);
  const perCompany = new Map();
  for (const r of (parsed && Array.isArray(parsed.leads) ? parsed.leads : [])) {
    if (!r || !r.first_name || !String(r.first_name).trim()) { dropped.no_name++; continue; }
    const personKey = urlKey(r.person_source_url);
    if (!personKey || !ev.seen.has(personKey)) { dropped.unsourced_person++; continue; }
    const domain = rules.domainOf(r.company_domain || r.company_website);
    if (!domain) { dropped.bad_domain++; continue; }
    if (skip.has(domain)) { dropped.excluded++; continue; }
    if ((perCompany.get(domain) || 0) >= 2) continue;
    perCompany.set(domain, (perCompany.get(domain) || 0) + 1);

    let email = null;
    let confidence = 'guessed';
    const published = String(r.email || '').trim().toLowerCase();
    const pubKey = urlKey(r.email_source_url);
    if (published && rules.syntaxOk(published) && published.endsWith(`@${domain}`) && pubKey && ev.seen.has(pubKey)) {
      email = published;
      confidence = 'published';
    } else {
      const pattern = rules.PATTERNS[r.email_pattern] ? r.email_pattern : null;
      const patKey = urlKey(r.pattern_source_url);
      email = rules.buildEmail(pattern || 'first.last', r.first_name, r.last_name, domain);
      confidence = pattern && patKey && ev.seen.has(patKey) ? 'pattern' : 'guessed';
    }

    const facts = [];
    for (const f of (Array.isArray(r.facts) ? r.facts : []).slice(0, 4)) {
      const k = urlKey(f && f.source_url);
      if (!f || !f.text || !k || !ev.seen.has(k) || !factIsSupported(f.text, ev.pages.get(k))) { dropped.unsupported_fact++; continue; }
      facts.push({ text: String(f.text).replace(/\s+/g, ' ').trim().slice(0, 400), source_url: f.source_url, kind: 'website' });
    }
    const linkedinKey = urlKey(r.person_linkedin);
    out.push({
      first_name: r.first_name,
      last_name: r.last_name || '',
      title: r.title || null,
      company_name: r.company_name || domain,
      company_website: `https://${domain}/`,
      person_linkedin: linkedinKey && ev.seen.has(linkedinKey) ? r.person_linkedin : null,
      email,
      email_confidence: confidence,
      city: r.city || null,
      country: r.country || null,
      industry: r.industry || null,
      company_size_bucket: sizeBucket(employeesOf(r.employees)),
      source: 'research',
      search_link: r.person_source_url,
      research: facts.slice(0, 2),
    });
  }
  return { leads: out, dropped };
}

function create({ apiKey, config = {} }) {
  const cfg = {
    baseUrl: (config.baseUrl || 'https://api.anthropic.com/v1').replace(/\/$/, ''),
    model: config.model || 'claude-sonnet-5-5',
    searchesPerBatch: Number(config.searchesPerBatch) || 8,
    fetchesPerBatch: Number(config.fetchesPerBatch) || 12,
    leadsPerBatch: Math.min(25, Number(config.leadsPerBatch) || 10),
  };
  const headers = { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' };
  return {
    name: 'research',
    batchSize: cfg.leadsPerBatch,
    requestBody: (args) => requestBody({ ...args, cfg }),
    async test() {
      await request('research', `${cfg.baseUrl}/models?limit=1`, { headers });
      return { ok: true, detail: `Connected. Model ${cfg.model}; up to ${cfg.searchesPerBatch} web searches per batch of ${cfg.leadsPerBatch} leads.` };
    },
    async findLeads({ icp, region, count, exclude = [] }) {
      const body = requestBody({ icp, region, count, exclude: exclude.slice(-300), cfg });
      const blocks = [];
      let data;
      let searches = 0;
      for (let i = 0; i <= MAX_CONTINUATIONS; i++) {
        data = await request('research', `${cfg.baseUrl}/messages`, { method: 'POST', headers, body, timeoutMs: 300000 });
        blocks.push(...(data.content || []));
        searches += (data.usage && data.usage.server_tool_use && data.usage.server_tool_use.web_search_requests) || 0;
        if (data.stop_reason !== 'pause_turn') break;
        // a long research turn was paused by the API: send the assistant turn back unchanged to continue it
        body.messages = [body.messages[0], { role: 'assistant', content: blocks.slice() }];
      }
      if (data.stop_reason === 'pause_turn') throw new ProviderError('research', 'the research turn did not finish', { retryable: true, code: 'pause_turn' });
      const finalText = finalAnswer(blocks);
      const parsed = parseJsonObject(finalText);
      const ev = evidence(blocks);
      const { leads, dropped } = parsed ? toLeads(parsed, ev, { exclude }) : { leads: [], dropped: { bad_output: 1 } };
      return {
        leads,
        dropped,
        searches,
        model: data.model || cfg.model,
        prompt: body.messages[0].content,
        raw: finalText.slice(0, 4000),
        badOutput: !parsed,
      };
    },
  };
}

module.exports = { create, toLeads, evidence, urlKey, factIsSupported, parseJsonObject, finalAnswer, employeesOf, requestBody: (a) => requestBody({ ...a, cfg: { model: 'claude-sonnet-5-5', searchesPerBatch: 8, fetchesPerBatch: 12, ...(a.cfg || {}) } }) };
