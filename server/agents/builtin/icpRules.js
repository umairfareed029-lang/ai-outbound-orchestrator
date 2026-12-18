'use strict';
// Built-in ICP engine: a transparent keyword taxonomy used when no LLM key is configured
// (and as the fallback when an LLM answer fails validation). Each category describes a type of
// SELLER and the customers that seller usually targets.

const C = (key, label, keywords, target) => ({ key, label, keywords, ...target });

const CATEGORIES = [
  C('support_software', 'Customer support software',
    ['help desk', 'helpdesk', 'ticket', 'tickets', 'ticketing', 'customer support', 'support team', 'support teams', 'support agents', 'live chat', 'shared inbox', 'csat', 'first response', 'knowledge base', 'customer service'],
    { target_industries: ['E-commerce', 'Software / SaaS'], buyer_roles: ['Head of Customer Support', 'Customer Support Manager', 'Head of Customer Experience', 'Customer Success Manager'], seniorities: ['head', 'director', 'manager'], sizes: ['11-50', '51-200'],
      pains: ['Ticket backlog grows faster than the support team', 'Slow first response times hurt customer satisfaction', 'Agents switch between email, chat and social inboxes all day'],
      angle: '{product} helps support leaders answer customers faster and cut ticket backlog without hiring more agents.' }),
  C('logistics_software', 'Logistics and fleet software',
    ['route', 'routes', 'routing', 'fleet', 'vehicles', 'vehicle', 'dispatch', 'dispatchers', 'courier', 'haulage', 'proof of delivery', 'drivers', 'logistics', '3pl', 'van', 'vans', 'multi-drop', 'deliveries'],
    { target_industries: ['Logistics & Supply Chain', 'Wholesale'], buyer_roles: ['Operations Director', 'Fleet Manager', 'Head of Logistics', 'Transport Manager'], seniorities: ['director', 'head', 'manager'], sizes: ['51-200', '201-1000'],
      pains: ['Fuel and mileage costs keep rising', 'Late or missed delivery windows upset customers', 'Dispatchers plan routes by hand every morning'],
      angle: '{product} helps operations teams deliver more with the same fleet by planning better routes automatically.' }),
  C('lead_generation_agency', 'B2B lead generation agency',
    ['cold email', 'outbound', 'lead generation', 'appointment setting', 'sales meetings', 'meetings booked', 'pipeline', 'prospects', 'reply rates', 'sequences', 'decision makers', 'new business'],
    { target_industries: ['Software / SaaS', 'Professional Services', 'Marketing agencies'], buyer_roles: ['Founder', 'CEO', 'Head of Sales', 'VP of Sales'], seniorities: ['founder', 'c_suite', 'vp', 'head'], sizes: ['1-10', '11-50', '51-200'],
      pains: ['Pipeline depends on referrals and is unpredictable', 'The sales team spends its time prospecting instead of closing', 'Previous outbound attempts landed in spam or got no replies'],
      angle: '{product} gives B2B founders a predictable flow of qualified sales meetings without building an outbound team.' }),
  C('hr_software', 'Recruiting and HR software',
    ['applicant tracking', 'ats', 'recruiting', 'recruiters', 'recruiter', 'hiring', 'candidates', 'candidate', 'job boards', 'talent acquisition', 'interviews', 'hr teams', 'onboarding new hires', 'time-to-hire'],
    { target_industries: ['Software / SaaS', 'Professional Services', 'Retail'], buyer_roles: ['HR Director', 'Head of Talent Acquisition', 'Talent Acquisition Manager', 'Head of People'], seniorities: ['director', 'head', 'manager'], sizes: ['51-200', '201-1000'],
      pains: ['Good candidates drop out during slow hiring processes', 'Recruiters juggle spreadsheets, inboxes and job boards', 'Hiring managers give late or inconsistent feedback'],
      angle: '{product} helps talent teams hire faster with one place for jobs, candidates and interview feedback.' }),
  C('accounting_software', 'Accounting and invoicing software',
    ['invoicing', 'invoices', 'invoice', 'bookkeeping', 'accounting', 'vat', 'expenses', 'expense', 'bank reconciliation', 'reconcile', 'cash flow', 'payroll', 'accountants', 'late payments'],
    { target_industries: ['Small businesses', 'Professional Services', 'Retail'], buyer_roles: ['Owner', 'Founder', 'Finance Manager', 'Financial Controller'], seniorities: ['owner', 'founder', 'manager'], sizes: ['1-10', '11-50'],
      pains: ['Owners lose evenings to bookkeeping', 'Late customer payments squeeze cash flow', 'VAT returns and receipts are a last-minute scramble'],
      angle: '{product} takes bookkeeping off the owner\'s plate and helps small businesses get paid faster.' }),
  C('cybersecurity', 'Cybersecurity services',
    ['security', 'ransomware', 'phishing', 'threats', 'threat', 'security operations', 'soc', 'endpoints', 'endpoint', 'iso 27001', 'cyber essentials', 'ciso', 'detection and response', 'malicious'],
    { target_industries: ['Financial Services', 'Professional Services', 'Manufacturing'], buyer_roles: ['IT Director', 'CISO', 'Head of IT', 'IT Manager'], seniorities: ['c_suite', 'director', 'head', 'manager'], sizes: ['51-200', '201-1000', '1000+'],
      pains: ['A small IT team cannot watch for threats around the clock', 'Staff still click on phishing emails', 'Compliance audits need evidence the team does not have time to collect'],
      angle: '{product} gives mid-sized companies round-the-clock threat monitoring without building an in-house security team.' }),
  C('ecommerce_tools', 'E-commerce growth tools',
    ['shopify', 'e-commerce', 'ecommerce', 'online store', 'repeat purchase', 'abandoned cart', 'lifetime value', 'direct-to-consumer', 'dtc', 'd2c', 'retention', 'win-back', 'brands'],
    { target_industries: ['Retail & E-commerce'], buyer_roles: ['Head of E-commerce', 'E-commerce Manager', 'Head of Growth', 'Founder'], seniorities: ['founder', 'head', 'manager'], sizes: ['11-50', '51-200'],
      pains: ['Customer acquisition costs keep climbing', 'Too few first-time buyers come back for a second order', 'Store data is spread across apps and hard to act on'],
      angle: '{product} helps online brands turn first-time buyers into repeat customers.' }),
  C('marketing_agency', 'Digital marketing agency',
    ['paid social', 'seo', 'branding', 'brand identity', 'media buyers', 'media buying', 'creative', 'digital marketing', 'marketing agency', 'website design', 'ads', 'content', 'campaigns'],
    { target_industries: ['Retail & E-commerce', 'Hospitality', 'Consumer brands'], buyer_roles: ['Marketing Director', 'Head of Marketing', 'CMO', 'Founder'], seniorities: ['c_suite', 'director', 'head', 'founder'], sizes: ['11-50', '51-200'],
      pains: ['Ad spend is rising while returns fall', 'Creative goes stale and campaigns stop performing', 'Managing several freelancers and agencies wastes time'],
      angle: '{product} gives consumer brands one partner for strategy, creative and ads that are tested every week.' }),
  C('edtech', 'Education and learning platform',
    ['learning management', 'lms', 'courses', 'students', 'teachers', 'schools', 'colleges', 'training', 'assessments', 'learners', 'l&d', 'quizzes', 'universities'],
    { target_industries: ['Education', 'Corporate training'], buyer_roles: ['Principal', 'Head of Learning and Development', 'L&D Manager', 'Director of Academics'], seniorities: ['director', 'head', 'manager'], sizes: ['51-200', '201-1000'],
      pains: ['Course material is scattered across tools and drives', 'It is hard to see which learners are falling behind', 'Compliance and onboarding training is tracked by hand'],
      angle: '{product} gives teachers and trainers one simple place for courses, assessments and learner progress.' }),
  C('construction_software', 'Construction management software',
    ['construction', 'contractors', 'contractor', 'site managers', 'site diaries', 'snagging', 'rfis', 'drawings', 'subcontractor', 'subcontractors', 'builders', 'fit-out', 'site'],
    { target_industries: ['Construction'], buyer_roles: ['Construction Director', 'Project Manager', 'Operations Director', 'Site Manager'], seniorities: ['director', 'manager'], sizes: ['51-200', '201-1000'],
      pains: ['Information gets lost between site and office', 'Snagging lists and drawings live in spreadsheets and emails', 'Delays from missing information push projects over budget'],
      angle: '{product} keeps site and office on the same page so projects finish on time and on budget.' }),
  C('web_development', 'Software and web development agency',
    ['web development', 'app development', 'software development', 'developers', 'mvp', 'custom software', 'mobile apps', 'react', 'node.js'],
    { target_industries: ['Startups', 'Software / SaaS', 'Retail & E-commerce'], buyer_roles: ['Founder', 'CTO', 'Head of Product'], seniorities: ['founder', 'c_suite', 'head'], sizes: ['1-10', '11-50'],
      pains: ['The product roadmap is blocked by a small engineering team', 'Hiring senior developers takes months', 'Previous outsourcing produced code that was hard to maintain'],
      angle: '{product} helps founders ship product faster with an experienced development team on demand.' }),
  C('crm_sales_software', 'CRM and sales software',
    ['crm', 'sales pipeline', 'deals', 'sales reps', 'forecasting', 'quota', 'sales team', 'revenue operations'],
    { target_industries: ['Software / SaaS', 'Professional Services'], buyer_roles: ['Head of Sales', 'Sales Director', 'Revenue Operations Manager'], seniorities: ['head', 'director', 'manager'], sizes: ['11-50', '51-200'],
      pains: ['Deals slip because follow-ups are missed', 'Forecasts are guesswork', 'Reps spend hours updating the CRM'],
      angle: '{product} helps sales teams keep every deal moving and forecast with confidence.' }),
  C('hospitality_tech', 'Restaurant and hospitality software',
    ['restaurant', 'restaurants', 'reservations', 'pos', 'menu', 'table bookings', 'hospitality', 'takeaway', 'kitchen'],
    { target_industries: ['Hospitality'], buyer_roles: ['Restaurant Owner', 'Operations Manager', 'General Manager'], seniorities: ['owner', 'manager'], sizes: ['11-50', '51-200'],
      pains: ['No-shows and empty tables cost revenue', 'Orders come in through too many channels', 'Staff rotas and stock are managed by hand'],
      angle: '{product} helps restaurant groups fill more tables and run service smoothly.' }),
  C('real_estate', 'Real estate services',
    ['property', 'properties', 'real estate', 'listings', 'tenants', 'landlords', 'estate agents', 'lettings', 'mortgage'],
    { target_industries: ['Real Estate'], buyer_roles: ['Managing Director', 'Branch Manager', 'Lettings Manager'], seniorities: ['director', 'manager'], sizes: ['11-50', '51-200'],
      pains: ['Leads from portals go cold before anyone calls back', 'Viewings and paperwork take too much admin time', 'Landlords expect faster updates'],
      angle: '{product} helps property teams respond faster and spend less time on admin.' }),
  C('manufacturing_software', 'Manufacturing operations software',
    ['erp', 'production', 'inventory', 'shop floor', 'mrp', 'plant', 'manufacturing', 'machines', 'oee'],
    { target_industries: ['Manufacturing'], buyer_roles: ['Operations Director', 'Plant Manager', 'Production Manager'], seniorities: ['director', 'manager'], sizes: ['51-200', '201-1000'],
      pains: ['Production planning relies on spreadsheets', 'Unplanned downtime hurts delivery dates', 'Stock levels are never quite right'],
      angle: '{product} gives manufacturers real-time visibility of production and stock.' }),
];

const GENERIC = {
  key: 'generic_b2b', label: 'General B2B services', target_industries: ['Professional Services', 'Software / SaaS'], buyer_roles: ['Founder', 'CEO', 'Managing Director', 'Head of Operations'],
  seniorities: ['founder', 'c_suite', 'director'], sizes: ['11-50', '51-200'],
  pains: ['Growth depends on a few channels', 'The team is stretched across too many tasks', 'Manual processes slow everything down'],
  angle: '{product} helps growing B2B companies save time and grow faster.',
};

const SIZE_HINTS = [
  [/\b(enterprise|global corporations|fortune 500|1,000\+ employees)\b/i, ['201-1000', '1000+']],
  [/\b(small business(es)?|freelancers|sole traders|startups?)\b/i, ['1-10', '11-50']],
];

function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function countMatches(text, keyword) {
  const re = new RegExp(`(^|[^a-z0-9])${escapeRe(keyword)}(?=$|[^a-z0-9])`, 'gi');
  return (text.match(re) || []).length;
}

function productName(profile) {
  const raw = profile.site_name || (profile.title || '').split(/\s[|–—-]\s/)[0] || '';
  return raw.trim().slice(0, 60) || 'Our product';
}

function productDescription(profile, name) {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const d = (profile.description || profile.h1 || '').split(/(?<=[.!?])\s/)[0].trim().replace(new RegExp(`^${esc}\\s+(is|are|provides|offers)\\s+`, 'i'), '');
  const words = d.split(/\s+/).filter(Boolean);
  if (!words.length) return name;
  return words.length > 22 ? `${words.slice(0, 22).join(' ')}…` : d.replace(/\.$/, '');
}

// Scores every category against the website text; heading text counts three times.
function infer(profile, region) {
  const head = `${profile.title || ''} ${profile.description || ''} ${profile.h1 || ''}`.toLowerCase();
  const body = (profile.text || '').toLowerCase();
  const scored = CATEGORIES.map((c) => {
    let score = 0;
    const hits = [];
    for (const k of c.keywords) {
      const n = 3 * countMatches(head, k) + countMatches(body, k);
      if (n) { score += Math.min(n, 6); hits.push(k); }
    }
    return { c, score, hits };
  }).sort((a, b) => b.score - a.score);

  const top = scored[0];
  const second = scored[1];
  const words = profile.word_count || body.split(/\s+/).filter(Boolean).length;
  const useGeneric = !top || top.score < 3;
  const cat = useGeneric ? GENERIC : top.c;
  const coverage = Math.min(1, (top ? top.score : 0) / 14);
  const margin = top && top.score ? (top.score - (second ? second.score : 0)) / top.score : 0;
  let confidence = useGeneric ? 0.3 : 0.35 + 0.4 * coverage + 0.25 * margin;
  if (words < 60) confidence *= 0.4;
  else if (words < 150) confidence *= 0.8;
  confidence = Math.max(0.05, Math.min(0.95, Number(confidence.toFixed(2))));

  let sizes = cat.sizes;
  for (const [re, s] of SIZE_HINTS) if (re.test(body)) { sizes = s; break; }

  const name = productName(profile);
  return {
    product: `${name}: ${productDescription(profile, name)}`.slice(0, 200),
    industry: cat.target_industries.join(', '),
    target_industries: cat.target_industries,
    company_size_bucket: sizes[0],
    company_size_buckets: sizes,
    target_geographies: [region],
    buyer_roles: cat.buyer_roles,
    seniorities: cat.seniorities,
    pain_points: cat.pains,
    messaging_angle: cat.angle.replace('{product}', name),
    category: cat.key,
    category_label: cat.label,
    evidence: useGeneric ? [] : top.hits.slice(0, 8),
    alternatives: scored.slice(1, 3).filter((s) => s.score > 0).map((s) => s.c.key),
    confidence,
  };
}

// Ready-made ICPs the operator can pick when automatic analysis fails (engine doc, error case A).
function templates(region) {
  return [...CATEGORIES, GENERIC].map((c) => ({
    key: c.key,
    label: c.label,
    icp: {
      product: '',
      industry: c.target_industries.join(', '),
      target_industries: c.target_industries,
      company_size_bucket: c.sizes[0],
      company_size_buckets: c.sizes,
      target_geographies: [region],
      buyer_roles: c.buyer_roles,
      seniorities: c.seniorities,
      pain_points: c.pains,
      messaging_angle: c.angle.replace('{product}', 'We'),
      category: c.key,
      category_label: c.label,
    },
  }));
}

module.exports = { CATEGORIES, GENERIC, infer, templates, productName };
