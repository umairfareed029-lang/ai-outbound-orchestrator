'use strict';
// ICP inference agent: website profile -> ideal customer profile JSON.
const llm = require('./llm');
const rules = require('./builtin/icpRules');
const audit = require('../services/audit');

const BUCKETS = ['1-10', '11-50', '51-200', '201-1000', '1000+'];
const strArr = (v, max) => Array.isArray(v) && v.length && v.length <= max && v.every((x) => typeof x === 'string' && x.trim());

function validate(o) {
  if (!o || typeof o !== 'object') return 'not an object';
  if (typeof o.product !== 'string' || !o.product.trim()) return 'product is missing';
  if (typeof o.industry !== 'string' || !o.industry.trim()) return 'industry is missing';
  if (!BUCKETS.includes(o.company_size_bucket)) return `company_size_bucket must be one of ${BUCKETS.join(', ')}`;
  if (!strArr(o.target_geographies, 10)) return 'target_geographies must be a non-empty array';
  if (!strArr(o.buyer_roles, 8)) return 'buyer_roles must have 1 to 8 job titles';
  if (!strArr(o.pain_points, 3) || o.pain_points.length !== 3) return 'pain_points must have exactly 3 items';
  if (typeof o.messaging_angle !== 'string' || !o.messaging_angle.trim()) return 'messaging_angle is missing';
  return null;
}

// Normalises an ICP (from the LLM, the rules engine or the operator's edits) to the stored shape.
function normalize(o, region) {
  const sizes = (Array.isArray(o.company_size_buckets) ? o.company_size_buckets : [o.company_size_bucket]).filter((b) => BUCKETS.includes(b));
  const geos = (o.target_geographies || []).map(String).filter(Boolean);
  if (region && !geos.includes(region)) geos.unshift(region);
  const list = (v) => (Array.isArray(v) ? v : String(v || '').split(/[,\n]/)).map((x) => String(x).trim()).filter(Boolean);
  return {
    product: String(o.product || '').trim().slice(0, 200),
    industry: String(o.industry || list(o.target_industries).join(', ')).trim().slice(0, 200),
    target_industries: list(o.target_industries).length ? list(o.target_industries) : list(o.industry),
    company_size_bucket: sizes[0] || '11-50',
    company_size_buckets: sizes.length ? [...new Set(sizes)] : ['11-50'],
    target_geographies: [...new Set(geos)].slice(0, 10),
    buyer_roles: list(o.buyer_roles).slice(0, 8),
    seniorities: list(o.seniorities).filter((s) => ['owner', 'founder', 'c_suite', 'partner', 'vp', 'head', 'director', 'manager', 'senior'].includes(s)),
    pain_points: list(o.pain_points).slice(0, 3),
    messaging_angle: String(o.messaging_angle || '').trim().slice(0, 400),
    category: o.category || null,
    category_label: o.category_label || null,
    evidence: o.evidence || [],
  };
}

async function infer({ profile, region, campaignId }) {
  const builtin = rules.infer(profile, region);
  if (await llm.enabled()) {
    const user = llm.fill(llm.prompt('icp.user'), { region, url: profile.url, title: profile.title, description: profile.description, text: (profile.text || '').slice(0, 6000) });
    const system = llm.prompt('icp.v1');
    try {
      const res = await llm.json({ system, user, validate, temperature: 0.2 });
      const icp = normalize({ ...res.data, category: builtin.category, category_label: builtin.category_label }, region);
      // the model's own confidence is capped when the website gave it very little text
      let confidence = Math.max(0, Math.min(1, Number(res.data.confidence) || 0.5));
      if ((profile.word_count || 0) < 60) confidence = Math.min(confidence, 0.3);
      await audit.log({ campaignId, entityType: 'campaign', entityId: campaignId, action: 'icp_inference', prompt: `${system}\n\n${user}`, response: res.raw, sourceUrl: profile.url, model: res.model });
      return { icp, confidence: Number(confidence.toFixed(2)), source: 'llm', model: res.model };
    } catch (e) {
      await audit.log({ campaignId, entityType: 'campaign', entityId: campaignId, action: 'icp_llm_rejected', prompt: `${system}\n\n${user}`, response: `${e.message}${e.attempts ? `\n${JSON.stringify(e.attempts)}` : ''}`, sourceUrl: profile.url });
    }
  }
  const icp = normalize(builtin, region);
  await audit.log({
    campaignId, entityType: 'campaign', entityId: campaignId, action: 'icp_inference',
    prompt: `Built-in ICP rules v1 on ${profile.url} (${profile.word_count || 0} words, ${profile.pages ? profile.pages.length : 1} pages)`,
    response: JSON.stringify({ ...icp, confidence: builtin.confidence, alternatives: builtin.alternatives }), sourceUrl: profile.url, model: 'builtin-icp-v1',
  });
  return { icp, confidence: builtin.confidence, source: 'builtin', model: 'builtin-icp-v1' };
}

module.exports = { infer, validate, normalize, templates: rules.templates };
