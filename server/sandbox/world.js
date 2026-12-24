'use strict';
// Sandbox world: a deterministic generator of fictional prospects and companies, standing in for Claude research.
// Every company uses the reserved ".example" domain and every person is invented, so the
// full pipeline can be demonstrated and tested without contacting real people.
const { rng } = require('../utils/rng');

const REGIONS = {
  'United States': { country: 'United States', cities: ['Austin', 'Denver', 'Chicago', 'Boston', 'Atlanta', 'Seattle', 'Columbus', 'Raleigh'], pool: 'en', tz: 'America/New_York' },
  'United Kingdom': { country: 'United Kingdom', cities: ['Manchester', 'Leeds', 'Bristol', 'Birmingham', 'Glasgow', 'London', 'Nottingham', 'Sheffield'], pool: 'en', tz: 'Europe/London' },
  Canada: { country: 'Canada', cities: ['Toronto', 'Vancouver', 'Calgary', 'Ottawa', 'Montreal', 'Halifax'], pool: 'en', tz: 'America/Toronto' },
  Australia: { country: 'Australia', cities: ['Sydney', 'Melbourne', 'Brisbane', 'Perth', 'Adelaide'], pool: 'en', tz: 'Australia/Sydney' },
  Germany: { country: 'Germany', cities: ['Berlin', 'Hamburg', 'Munich', 'Cologne', 'Leipzig', 'Stuttgart'], pool: 'de', tz: 'Europe/Berlin' },
  'United Arab Emirates': { country: 'United Arab Emirates', cities: ['Dubai', 'Abu Dhabi', 'Sharjah'], pool: 'ae', tz: 'Asia/Dubai' },
  Pakistan: { country: 'Pakistan', cities: ['Lahore', 'Karachi', 'Islamabad', 'Faisalabad', 'Multan'], pool: 'pk', tz: 'Asia/Karachi' },
  Europe: { country: null, cities: ['Amsterdam', 'Dublin', 'Lisbon', 'Copenhagen', 'Madrid', 'Warsaw'], pool: 'eu', tz: 'Europe/Amsterdam',
    countries: { Amsterdam: 'Netherlands', Dublin: 'Ireland', Lisbon: 'Portugal', Copenhagen: 'Denmark', Madrid: 'Spain', Warsaw: 'Poland' } },
};

const NAMES = {
  en: { first: ['Olivia', 'James', 'Amelia', 'Noah', 'Sophie', 'Daniel', 'Grace', 'Ethan', 'Chloe', 'Liam', 'Hannah', 'Ryan', 'Megan', 'Jack', 'Priya', 'Marcus', 'Aisha', 'Tom', 'Laura', 'Ben', 'Nadia', 'Chris', 'Emily', 'Sam'],
    last: ['Walker', 'Hughes', 'Patel', 'Bennett', 'Carter', 'Morgan', 'Shaw', 'Ellis', 'Turner', 'Reid', 'Khan', 'Brooks', 'Foster', 'Hayes', 'Murray', 'Price', 'Doyle', 'Grant', 'Nguyen', 'Lopez'] },
  de: { first: ['Lukas', 'Anna', 'Jonas', 'Lea', 'Felix', 'Mia', 'Paul', 'Lena', 'Max', 'Sophie', 'Elias', 'Hannah'],
    last: ['Schmidt', 'Wagner', 'Becker', 'Hoffmann', 'Koch', 'Richter', 'Klein', 'Wolf', 'Neumann', 'Braun'] },
  ae: { first: ['Omar', 'Fatima', 'Rashid', 'Layla', 'Khalid', 'Mariam', 'Arjun', 'Sara', 'Yusuf', 'Noura', 'Daniel', 'Hessa'],
    last: ['Al Mansoori', 'Haddad', 'Nair', 'Al Suwaidi', 'Khoury', 'Menon', 'Farouk', 'Al Hashimi', 'Pereira', 'Saleh'] },
  pk: { first: ['Ahmed', 'Ayesha', 'Bilal', 'Hira', 'Usman', 'Zainab', 'Hamza', 'Sana', 'Ali', 'Mahnoor', 'Saad', 'Iqra'],
    last: ['Khan', 'Malik', 'Butt', 'Qureshi', 'Siddiqui', 'Raza', 'Chaudhry', 'Sheikh', 'Iqbal', 'Hussain'] },
  eu: { first: ['Sven', 'Ines', 'Mateo', 'Clara', 'Joost', 'Aoife', 'Piotr', 'Freja', 'Luca', 'Marta', 'Niamh', 'Tomas'],
    last: ['de Vries', 'Murphy', 'Silva', 'Jensen', 'Garcia', 'Kowalski', 'Bakker', 'Ferreira', 'Nielsen', 'Byrne'] },
};

// Prospect industry kits: company name stems and quotable (fictional) facts.
const KITS = {
  ecommerce: { label: 'Retail & E-commerce', stems: ['Willow & Co', 'Northbay Goods', 'Kindred Home', 'Juniper Outfitters', 'Brightleaf Beauty', 'Harbour Coffee', 'Fable Kids', 'Ridge Supply', 'Marlow Pets', 'Copperline'],
    facts: ['{C} now ships to {n} countries from its {city} warehouse.', '{C} launched a new eco-friendly product range in {month}.', '{C} opened its first physical store in {city} this year.', '{C} is hiring {k} customer service advisors in {city}.', '{C} answers customer questions through live chat seven days a week.'] },
  saas: { label: 'Computer Software', stems: ['Lattice Cloud', 'Quillstack', 'Orbitly', 'Tallyhub', 'Signalpath', 'Brickwise', 'Nexa Labs', 'Pivotal Grid', 'Kitebase', 'Clearform'],
    facts: ['{C} released version {v} of its platform in {month}.', '{C} now serves more than {n}00 customers across {region}.', '{C} is hiring {k} engineers for its {city} office.', '{C} added a new integration with Slack and Microsoft Teams this quarter.', '{C} runs a public status page and a help centre with {n}0 articles.'] },
  logistics: { label: 'Logistics & Supply Chain', stems: ['Northwind Freight', 'Swiftline Couriers', 'Atlas Haulage', 'Greenroute Logistics', 'Keystone Distribution', 'Bluewater Freight', 'Crown Parcel', 'Meridian Transport'],
    facts: ['{C} added {k}0 electric vans to its delivery fleet this year.', '{C} opened a new distribution hub in {city} in {month}.', '{C} now delivers to every postcode in {country} within 48 hours.', '{C} is hiring {k} delivery drivers in {city}.'] },
  manufacturing: { label: 'Manufacturing', stems: ['Ironvale Components', 'Precision Forge', 'Helix Plastics', 'Oakridge Fabrication', 'Summit Packaging', 'Corvid Engineering', 'Trident Metals'],
    facts: ['{C} invested in a new production line at its {city} plant this year.', '{C} achieved ISO 9001 certification in {month}.', '{C} exports components to {n} countries.', '{C} is hiring {k} machine operators for its night shift.'] },
  services: { label: 'Professional Services', stems: ['Calder Partners', 'Ashby Consulting', 'Linwood Advisory', 'Hartley & Rowe', 'Stonebridge Group', 'Bellmont Associates', 'Vantage Point Consulting'],
    facts: ['{C} opened a second office in {city} in {month}.', '{C} advises more than {n}0 mid-sized companies on growth strategy.', '{C} published a guide on hiring sales teams this year.', '{C} is hiring {k} junior consultants for its {city} team.'] },
  agency: { label: 'Marketing & Advertising', stems: ['Bold Fern Studio', 'Signal & Noise', 'Paperplane Digital', 'Hightide Media', 'Mosaic Growth', 'Little Giant Agency', 'Orchard Creative'],
    facts: ['{C} won a new retail client and grew its team to {n} people this year.', '{C} launched a podcast about B2B marketing in {month}.', '{C} manages paid campaigns for {n} e-commerce brands.', '{C} is hiring {k} account managers in {city}.'] },
  education: { label: 'Education', stems: ['Riverside Academy', 'Brookfield College', 'Northgate School', 'Summit Learning Trust', 'Oakwood Institute', 'Crescent Skills Centre'],
    facts: ['{C} opened a new science block in {month}.', '{C} now teaches {n}00 students across two campuses in {city}.', '{C} introduced a blended learning programme this year.', '{C} is recruiting {k} teaching assistants for next term.'] },
  construction: { label: 'Construction', stems: ['Granite Build', 'Redbrick Contractors', 'Keel & Co Construction', 'Northstone Developments', 'Ashlar Group', 'Cobalt Fit-Out'],
    facts: ['{C} started work on a {n}0-home development in {city} this year.', '{C} completed a school extension project in {month}.', '{C} is hiring {k} site managers.', '{C} runs {n} active construction sites across {country}.'] },
  hospitality: { label: 'Hospitality', stems: ['Saffron Kitchen Group', 'The Harbour Hotels', 'Copper Pot Restaurants', 'Lantern Inns', 'Mesa Street Food', 'Olive Grove Dining'],
    facts: ['{C} opened its {k}th restaurant in {city} in {month}.', '{C} launched online ordering for delivery and collection this year.', '{C} is hiring {k} front-of-house staff for the summer season.'] },
  finance: { label: 'Financial Services', stems: ['Sterling Ledger', 'Brightwater Wealth', 'Keystone Accountants', 'Fairway Finance', 'Clearview Payroll', 'Arbor Capital Advisors'],
    facts: ['{C} now manages payroll for more than {n}0 local businesses.', '{C} opened a new client office in {city} in {month}.', '{C} became a certified B Corporation this year.', '{C} is hiring {k} trainee accountants.'] },
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'September', 'October', 'November'];

// Which prospect kits match the ICP's target industries.
function kitsFor(icp) {
  const text = `${(icp.target_industries || []).join(' ')} ${icp.industry || ''}`.toLowerCase();
  const map = [
    ['ecommerce', /e-?commerce|retail|shopify|consumer|d2c|dtc|brand/], ['saas', /saas|software|technology|tech|it services/],
    ['logistics', /logistic|courier|freight|transport|haulage|delivery|supply chain|wholesale/], ['manufacturing', /manufactur|industrial|engineering/],
    ['services', /consult|professional services|legal|law|accounting firm/], ['agency', /agency|agencies|marketing|advertising/],
    ['education', /education|school|college|universit|training|l&d/], ['construction', /construction|contractor|builder|fit-out/],
    ['hospitality', /hospitality|restaurant|hotel|food/], ['finance', /financ|accountan|bookkeep|payroll|small business/],
  ];
  const kits = map.filter(([, re]) => re.test(text)).map(([k]) => k);
  return kits.length ? kits : ['services', 'saas'];
}

const withThe = (place) => (/^(United|Netherlands)/.test(place) ? `the ${place}` : place);
const slugify = (s) => s.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const SIZE_FOR = { '1-10': [3, 10], '11-50': [12, 50], '51-200': [55, 200], '201-1000': [210, 950], '1000+': [1100, 5000] };

// Generates `count` fictional prospects for an ICP. `seed` makes the output reproducible.
// The output for a smaller count is always the start of the output for a larger one (same seed), so batches of a
// campaign can be served as consecutive slices.
function generateLeads({ icp, region, count, seed, source = 'research' }) {
  const r = rng(`${seed}:${source}`);
  const reg = REGIONS[region] || REGIONS['United Kingdom'];
  const names = NAMES[reg.pool];
  const kits = kitsFor(icp);
  const roles = (icp.buyer_roles && icp.buyer_roles.length ? icp.buyer_roles : ['Founder', 'Operations Director']).slice(0, 6);
  const sizes = (icp.company_size_buckets && icp.company_size_buckets.length ? icp.company_size_buckets : [icp.company_size_bucket || '11-50']).filter((b) => SIZE_FOR[b]);
  const companies = [];
  const leads = [];
  const usedEmails = new Set();
  for (let i = 0; i < count; i++) {
    // roughly 1.6 prospects per company, like a real people search
    let company = companies.length && r.chance(0.38) ? r.pick(companies) : null;
    if (!company) {
      const kit = KITS[r.pick(kits)];
      const stem = kit.stems[companies.length % kit.stems.length];
      const suffix = companies.length >= kit.stems.length ? ` ${r.pick(['Group', 'Ltd', 'Co', 'Partners', 'Labs', 'UK', 'Global'])}` : '';
      const name = `${stem}${suffix}`.replace(/\s+(Ltd|Co)\s+(Ltd|Co)$/, ' $1');
      const city = r.pick(reg.cities);
      const country = reg.country || reg.countries[city];
      const bucket = r.pick(sizes.length ? sizes : ['11-50']);
      const [lo, hi] = SIZE_FOR[bucket] || [11, 50];
      const domain = `${slugify(name)}${companies.length >= 40 ? `-${companies.length}` : ''}.example`;
      const vars = { C: name, n: r.int(3, 40), k: r.int(2, 9), v: `${r.int(2, 6)}.${r.int(0, 9)}`, month: r.pick(MONTHS), city, country: withThe(country || 'Europe'), region: withThe(region) };
      const order = kit.facts.map((_, idx) => idx);
      for (let j = order.length - 1; j > 0; j--) { const x = Math.floor(r.next() * (j + 1)); [order[j], order[x]] = [order[x], order[j]]; }
      const facts = order.slice(0, 2).map((idx) => kit.facts[idx].replace(/\{(\w+)\}/g, (_, k) => vars[k]));
      company = { name, domain, city, country, bucket, employees: r.int(lo, hi), industry: kit.label, facts };
      companies.push(company);
    }
    let first; let last; let email;
    for (let tries = 0; tries < 20; tries++) {
      first = r.pick(names.first);
      last = r.pick(names.last);
      const local = r.weighted([[`${first}.${last}`, 6], [`${first}`, 2], [`${first[0]}${last}`, 2]]).toLowerCase().replace(/[^a-z.]/g, '');
      email = `${local}@${company.domain}`;
      if (!usedEmails.has(email)) break;
    }
    usedEmails.add(email);
    const title = r.pick(roles);
    // how the address was found: published on a page, built from a pattern seen on the web, or guessed
    const emailConfidence = r.weighted([['pattern', 70], ['published', 15], ['guessed', 15]]);
    leads.push({
      first_name: first,
      last_name: last,
      title,
      company_name: company.name,
      company_website: `https://${company.domain}/`,
      company_linkedin: `https://linkedin.example/company/${company.domain.replace('.example', '')}`,
      person_linkedin: `https://linkedin.example/in/${slugify(`${first}-${last}`)}-${r.int(100, 999)}`,
      email,
      email_confidence: emailConfidence,
      city: company.city,
      country: company.country,
      industry: company.industry,
      company_size_bucket: company.bucket,
      source,
      external_id: `sbx-${source}-${slugify(email)}`,
      search_link: `https://${company.domain}/team`,
      research: company.facts.map((t, idx) => ({ text: t, source_url: `https://${company.domain}/${idx === 0 ? 'about' : 'news'}`, kind: 'website' })),
    });
  }
  return leads;
}

module.exports = { REGIONS, KITS, generateLeads, kitsFor };
