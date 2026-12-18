'use strict';
// Copywriting agent: writes one personalised sequence per lead (subject, first line, body,
// call to action and follow-ups), then applies the hallucination guardrail.
const llm = require('./llm');
const tpl = require('./builtin/copyTemplates');
const guard = require('./guardrail');
const audit = require('../services/audit');
const { wordCount, normalize, originalPhrase } = require('../utils/text');
const { productName } = require('./builtin/icpRules');

const PROOF_RE = /(customers|clients|brands|teams|businesses|companies|schools|vehicles|booked|users)/i;
const NOT_PROOF = /^(built for|designed for|we work|our mission|ideal for)/i;

function sellerContext(campaign) {
  const profile = campaign.website_profile || {};
  const name = productName(profile);
  const facts = (profile.facts || []).map((f) => f.text);
  const candidates = facts.filter((f) => !NOT_PROOF.test(f));
  const proof = candidates.find((f) => /^(trusted|used|loved|relied on) by/i.test(f))
    || candidates.find((f) => /^(more than|over|\d)/i.test(f) && /\d/.test(f) && PROOF_RE.test(f))
    || candidates.find((f) => PROOF_RE.test(f) && /\d/.test(f))
    || candidates.find((f) => PROOF_RE.test(f)) || null;
  return { name, facts, proof, text: profile.text || '' };
}

function validateLlm(count) {
  return (o) => {
    if (!o || typeof o !== 'object') return 'not an object';
    const sw = wordCount(o.subject);
    if (sw < 4 || sw > 7) return `subject must be 4-7 words (it has ${sw})`;
    const fw = wordCount(o.first_line);
    if (!fw || fw > 28) return `first_line must be one sentence of at most 28 words (it has ${fw})`;
    const bw = wordCount(o.body);
    if (bw < 120 || bw > 160) return `body must be 120-160 words (it has ${bw})`;
    if (!normalize(o.body).includes(normalize(o.first_line).split(' ').slice(0, 6).join(' '))) return 'body must contain the first_line';
    if (typeof o.cta_text !== 'string' || !o.cta_text.trim()) return 'cta_text is missing';
    if (!Array.isArray(o.followups) || o.followups.length !== count) return `followups must have exactly ${count} items`;
    for (const f of o.followups) { const n = wordCount(f); if (n < 15 || n > 90) return `each follow-up must be 15-90 words (one has ${n})`; }
    return null;
  };
}

function builtin({ lead, campaign, icp, seller, sender, count }) {
  const snippets = lead.research || [];
  let chosen = null;
  for (let i = 0; i < snippets.length && !chosen; i++) {
    const line = tpl.firstLineFrom(snippets[i].text, `${lead.lead_id}:${i}`);
    const check = guard.checkFirstLine(line, snippets);
    if (check.ok) chosen = { line, check, snippet: snippets[check.snippetIndex] };
  }
  const firstLine = chosen ? chosen.line : guard.safeFirstLine(lead);
  const parts = tpl.compose({ lead, firstLine, icp, productName: seller.name, proof: seller.proof, sender, followupCount: count, seed: lead.lead_id });
  return {
    subject: parts.subject,
    first_line: firstLine,
    body: parts.body,
    cta_text: parts.cta_text,
    followups: parts.followups,
    grounded: Boolean(chosen),
    source_snippet: chosen ? chosen.snippet.text : (snippets[0] ? snippets[0].text : 'n/a: no verifiable fact found, neutral opening used'),
    source_url: chosen ? chosen.snippet.source_url : (snippets[0] ? snippets[0].source_url : null),
    notes: chosen ? originalPhrase(chosen.snippet.text, chosen.check.phrase) : null,
    checks: { first_line: chosen ? chosen.check : guard.checkFirstLine(firstLine, snippets), proof_grounded: parts.proofGrounded, words: wordCount(parts.body) },
    generator: 'builtin',
    model: 'builtin-copy-v1',
  };
}

async function write({ lead, campaign, sender }) {
  const icp = campaign.icp_definition || {};
  const gaps = (campaign.cadence_config && campaign.cadence_config.gaps) || [3, 4];
  const count = gaps.length;
  const seller = sellerContext(campaign);
  const snippets = lead.research || [];
  let result = null;
  let prompt = '';
  let raw = '';

  if (await llm.enabled()) {
    const system = llm.fill(llm.prompt('copy.v1'), {
      product: icp.product || seller.name,
      icp_summary: `${(icp.buyer_roles || []).join(', ')} at ${icp.industry || 'B2B'} companies (${(icp.company_size_buckets || []).join(', ')} employees)`,
      angle: icp.messaging_angle || '',
      pains: (icp.pain_points || []).join('; '),
      first_name: lead.first_name,
      sender,
      followup_count: count,
      guardrail: llm.prompt('guardrail'),
    });
    const user = llm.fill(llm.prompt('copy.user'), {
      first_name: lead.first_name, last_name: lead.last_name, title: lead.title || '', company: lead.company_name || '',
      industry: lead.industry || '', location: [lead.city, lead.country].filter(Boolean).join(', '),
      snippets: snippets.length ? snippets.map((s) => `- ${s.text} (${s.source_url || 'provider data'})`).join('\n') : '- (none)',
      seller_facts: seller.facts.length ? seller.facts.slice(0, 12).map((f) => `- ${f}`).join('\n') : '- (none)',
    });
    prompt = `${system}\n\n${user}`;
    try {
      const res = await llm.json({ system, user, validate: validateLlm(count), temperature: 0.4 });
      raw = res.raw;
      const o = res.data;
      const check = guard.checkFirstLine(o.first_line, snippets);
      const claimSources = [...snippets.map((s) => s.text), seller.text, ...seller.facts];
      const badClaims = guard.unsupportedClaims([o.subject, o.body, ...o.followups].join('\n'), claimSources);
      if (badClaims.length) throw new Error(`unsupported claims in email: ${badClaims.join(', ')}`);
      let firstLine = o.first_line.trim();
      let body = o.body.trim();
      if (!check.ok) {
        const safe = guard.safeFirstLine(lead);
        body = body.replace(firstLine, safe);
        firstLine = safe;
      }
      result = {
        subject: o.subject.trim(), first_line: firstLine, body, cta_text: o.cta_text.trim(), followups: o.followups.map((f) => f.trim()),
        grounded: check.ok,
        source_snippet: check.snippet || (snippets[0] ? snippets[0].text : 'n/a: no verifiable fact found, neutral opening used'),
        source_url: check.snippetIndex >= 0 ? snippets[check.snippetIndex].source_url : null,
        notes: check.ok ? originalPhrase(check.snippet, check.phrase) : null,
        checks: { first_line: check, words: wordCount(body), replaced_first_line: !check.ok },
        generator: 'llm', model: res.model,
      };
    } catch (e) {
      await audit.log({ campaignId: campaign.campaign_id, entityType: 'lead', entityId: lead.lead_id, action: 'copy_llm_rejected', prompt, response: `${e.message}${raw ? `\n${raw}` : ''}` });
      result = null;
    }
  }
  if (!result) {
    result = builtin({ lead, campaign, icp, seller, sender, count });
    prompt = `Built-in copywriter v1. Lead: ${lead.first_name} ${lead.last_name}, ${lead.title || ''} at ${lead.company_name || ''}. Snippets: ${JSON.stringify(snippets.map((s) => s.text))}`;
    raw = JSON.stringify({ subject: result.subject, first_line: result.first_line, body: result.body, followups: result.followups });
  }
  await audit.log({
    campaignId: campaign.campaign_id, entityType: 'lead', entityId: lead.lead_id, action: 'copywriting',
    prompt, response: raw, sourceUrl: result.source_url, model: result.model,
  });
  await audit.log({
    campaignId: campaign.campaign_id, entityType: 'lead', entityId: lead.lead_id, action: 'guardrail',
    prompt: `First line: ${result.first_line}\nSource snippet: ${result.source_snippet}`,
    response: result.grounded ? `PASS (${result.checks.first_line.sharedWords} consecutive words shared with the source)` : `NEUTRAL LINE USED: ${(result.checks.first_line.reasons || []).join(', ') || 'no grounded line available'}`,
    sourceUrl: result.source_url, model: 'guardrail-v1',
  });
  return result;
}

module.exports = { write, builtin, sellerContext, validateLlm };
