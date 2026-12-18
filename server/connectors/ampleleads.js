'use strict';
// AmpleLeads connector (live). Asynchronous fulfilment of an Apollo search link.
// API reference checked December 2026: POST /v1/apollo/scrape, GET /v1/apollo/status/{run_id}, GET /v1/apollo/export/{run_id}.
const { request } = require('./http');
const { sizeBucket } = require('./normalize');

function toLead(r, searchLink) {
  return {
    first_name: r.first_name,
    last_name: r.last_name,
    full_name: r.full_name,
    title: r.title,
    company_name: r.company_name,
    company_website: r.company_website || (r.company_domain ? `https://${r.company_domain}` : null),
    company_linkedin: r.company_linkedin,
    person_linkedin: r.linkedin,
    email: r.email,
    city: r.city,
    country: r.country,
    industry: r.industry,
    company_size_bucket: sizeBucket(r.employees_count),
    source: 'ampleleads',
    external_id: r.person_id,
    search_link: searchLink,
    research: [r.company_short_description, r.company_seo_description]
      .filter(Boolean)
      .map((t) => ({ text: t, source_url: r.company_website || null, kind: 'provider_description' })),
  };
}

function create({ apiKey, config = {} }) {
  const base = (config.baseUrl || 'https://api.ampleleads.io/v1').replace(/\/$/, '');
  const key = `api_key=${encodeURIComponent(apiKey)}`;
  return {
    name: 'ampleleads',
    async test() {
      const data = await request('ampleleads', `${base}/credits?${key}`);
      const credits = data && data.data ? data.data.available_credits : undefined;
      return { ok: true, detail: `Connected. Available credits: ${credits ?? 'unknown'}.` };
    },
    async start({ searchLink, count, name }) {
      const data = await request('ampleleads', `${base}/apollo/scrape?${key}`, {
        method: 'POST',
        body: { apollo_url: searchLink, fetch_count: Math.max(100, Math.min(50000, count)), file_name: name },
      });
      const runId = (data && data.data && data.data.run_id) || (data && data.run_id);
      if (!runId) throw new Error('AmpleLeads did not return a run_id');
      return { runId };
    },
    async status(runId) {
      const data = await request('ampleleads', `${base}/apollo/status/${encodeURIComponent(runId)}?${key}`);
      const d = (data && data.data) || data || {};
      return { status: d.status, leadsExtracted: d.leads_extracted || 0, csvUrl: d.output_csv_url || null };
    },
    async results(runId, searchLink, limit) {
      const out = [];
      for (let offset = 0; out.length < limit; offset += 1000) {
        const data = await request('ampleleads', `${base}/apollo/export/${encodeURIComponent(runId)}?${key}&offset=${offset}&limit=1000`);
        const rows = Array.isArray(data) ? data : (data && (data.data || data.rows)) || [];
        out.push(...rows);
        if (rows.length < 1000) break;
      }
      return out.slice(0, limit).map((r) => toLead(r, searchLink));
    },
  };
}

module.exports = { create, toLead };
