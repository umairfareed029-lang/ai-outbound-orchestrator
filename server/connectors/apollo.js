'use strict';
// Apollo.io connector (live). People Search (0 credits) finds prospects; Bulk People Enrichment adds emails.
// API reference checked December 2026: POST /api/v1/mixed_people/api_search, POST /api/v1/people/bulk_match.
const { request } = require('./http');
const { sizeBucket } = require('./normalize');

const SIZE_RANGES = { '1-10': '1,10', '11-50': '11,50', '51-200': '51,200', '201-1000': '201,1000', '1000+': '1001,1000000' };

function buildSearch(icp, region) {
  const titles = (icp.buyer_roles || []).slice(0, 10);
  const locations = (icp.target_geographies && icp.target_geographies.length ? icp.target_geographies : [region]).slice(0, 10);
  const sizes = (icp.company_size_buckets || [icp.company_size_bucket]).filter(Boolean).map((b) => SIZE_RANGES[b]).filter(Boolean);
  return { person_titles: titles, person_locations: locations, organization_num_employees_ranges: sizes, person_seniorities: icp.seniorities || [] };
}

// Link that opens the same search in the Apollo web app; AmpleLeads accepts this link as its input.
function searchLink(icp, region) {
  const q = buildSearch(icp, region);
  const parts = ['page=1'];
  for (const t of q.person_titles) parts.push(`personTitles[]=${encodeURIComponent(t)}`);
  for (const l of q.person_locations) parts.push(`personLocations[]=${encodeURIComponent(l)}`);
  for (const s of q.organization_num_employees_ranges) parts.push(`organizationNumEmployeesRanges[]=${encodeURIComponent(s)}`);
  for (const s of q.person_seniorities) parts.push(`personSeniorities[]=${encodeURIComponent(s)}`);
  parts.push('contactEmailStatusV2[]=verified', 'sortAscending=false', 'sortByField=recommendations_score');
  return `https://app.apollo.io/#/people?${parts.join('&')}`;
}

function qs(params) {
  const out = [];
  for (const [k, v] of Object.entries(params)) {
    if (Array.isArray(v)) v.forEach((x) => out.push(`${encodeURIComponent(`${k}[]`)}=${encodeURIComponent(x)}`));
    else if (v !== undefined && v !== null && v !== '') out.push(`${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
  }
  return out.join('&');
}

function create({ apiKey, config = {} }) {
  const base = (config.baseUrl || 'https://api.apollo.io/api/v1').replace(/\/$/, '');
  const headers = { 'x-api-key': apiKey, 'Cache-Control': 'no-cache' };

  async function searchPage(icp, region, page, perPage) {
    const params = { ...buildSearch(icp, region), page, per_page: perPage };
    return request('apollo', `${base}/mixed_people/api_search?${qs(params)}`, { method: 'POST', headers, body: {} });
  }

  async function enrich(people) {
    const out = [];
    for (let i = 0; i < people.length; i += 10) {
      const batch = people.slice(i, i + 10);
      const data = await request('apollo', `${base}/people/bulk_match`, {
        method: 'POST',
        headers,
        body: { details: batch.map((p) => ({ id: p.id, first_name: p.first_name, organization_name: p.organization && p.organization.name })) },
      });
      const matches = (data && data.matches) || [];
      batch.forEach((p, idx) => out.push(matches[idx] || null));
    }
    return out;
  }

  return {
    name: 'apollo',
    buildSearch,
    searchLink,
    async test() {
      const data = await request('apollo', `${base}/mixed_people/api_search?${qs({ person_titles: ['ceo'], page: 1, per_page: 1 })}`, { method: 'POST', headers, body: {} });
      return { ok: true, detail: `People Search reachable (${data && data.total_entries !== undefined ? data.total_entries : 'n/a'} matches for a test query).` };
    },
    // Returns normalised leads (with email when Apollo could enrich the person).
    async search({ icp, region, maxLeads }) {
      const perPage = Math.min(100, maxLeads);
      const found = [];
      for (let page = 1; found.length < maxLeads && page <= 500; page++) {
        const data = await searchPage(icp, region, page, perPage);
        const people = (data && data.people) || [];
        found.push(...people);
        if (people.length < perPage) break;
      }
      const picked = found.slice(0, maxLeads);
      const enriched = await enrich(picked);
      const link = searchLink(icp, region);
      return picked.map((p, i) => {
        const e = enriched[i] || {};
        const org = e.organization || p.organization || {};
        return {
          first_name: e.first_name || p.first_name || '',
          last_name: e.last_name || '',
          title: e.title || p.title || null,
          company_name: org.name || null,
          company_website: org.website_url || (org.primary_domain ? `https://${org.primary_domain}` : null),
          company_linkedin: org.linkedin_url || null,
          person_linkedin: e.linkedin_url || null,
          email: e.email || null,
          city: e.city || null,
          country: e.country || null,
          industry: org.industry || null,
          company_size_bucket: sizeBucket(org.estimated_num_employees),
          source: 'apollo',
          external_id: p.id || null,
          search_link: link,
          research: [org.short_description, org.seo_description].filter(Boolean).map((t) => ({ text: t, source_url: org.website_url || null, kind: 'provider_description' })),
        };
      });
    },
  };
}

module.exports = { create, buildSearch, searchLink, SIZE_RANGES };
