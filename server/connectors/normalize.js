'use strict';
// Lead normalisation shared by every lead source (engine doc section 3: lead CSV columns).

function sizeBucket(n) {
  const v = Number(String(n || '').replace(/[^0-9]/g, ''));
  if (!v) return null;
  if (v <= 10) return '1-10';
  if (v <= 50) return '11-50';
  if (v <= 200) return '51-200';
  if (v <= 1000) return '201-1000';
  return '1000+';
}

const clean = (s, max) => {
  if (s === null || s === undefined) return null;
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, max) : null;
};

const EMAIL_RE = /^[^\s@,;<>()]+@[^\s@,;<>()]+\.[a-z]{2,}$/i;

function url(s) {
  const t = clean(s, 500);
  if (!t) return null;
  const withScheme = /^https?:\/\//i.test(t) ? t : `https://${t}`;
  try { return new URL(withScheme).toString(); } catch { return null; }
}

function lead(input) {
  const email = clean(input.email, 254);
  const out = {
    first_name: clean(input.first_name, 80) || '',
    last_name: clean(input.last_name, 80) || '',
    title: clean(input.title, 200),
    company_name: clean(input.company_name, 200),
    company_website: url(input.company_website),
    company_linkedin: url(input.company_linkedin),
    person_linkedin: url(input.person_linkedin),
    email: email && EMAIL_RE.test(email) ? email.toLowerCase() : null,
    city: clean(input.city, 120),
    country: clean(input.country, 120),
    industry: clean(input.industry, 200),
    company_size_bucket: ['1-10', '11-50', '51-200', '201-1000', '1000+'].includes(input.company_size_bucket) ? input.company_size_bucket : sizeBucket(input.company_size_bucket),
    source: input.source === 'research' ? 'research' : 'csv',
    email_confidence: ['published', 'pattern', 'guessed'].includes(input.email_confidence) ? input.email_confidence : null,
    external_id: clean(input.external_id, 120),
    search_link: input.search_link || null,
    research: Array.isArray(input.research) ? input.research.filter((r) => r && r.text).slice(0, 8) : [],
  };
  if (!out.first_name && input.full_name) {
    const parts = String(input.full_name).trim().split(/\s+/);
    out.first_name = parts.shift() || '';
    out.last_name = out.last_name || parts.join(' ');
  }
  return out;
}

module.exports = { sizeBucket, lead, EMAIL_RE, clean };
