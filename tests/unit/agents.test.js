'use strict';
const { setupEnv } = require('../helpers');
setupEnv('unit-agents');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const guard = require('../../server/agents/guardrail');
const icpRules = require('../../server/agents/builtin/icpRules');
const icpAgent = require('../../server/agents/icpAgent');
const copyAgent = require('../../server/agents/copyAgent');
const replyRules = require('../../server/agents/builtin/replyRules');
const replyAgent = require('../../server/agents/replyAgent');
const llm = require('../../server/agents/llm');
const world = require('../../server/sandbox/world');
const { extract, factsFrom } = require('../../server/connectors/scraper');
const { wordCount } = require('../../server/utils/text');

function profileOf(site) {
  const dir = path.join(__dirname, '..', '..', 'public', 'demo-sites', site);
  let text = ''; let main;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.html'))) {
    const e = extract(fs.readFileSync(path.join(dir, f), 'utf8'), `https://${site}.example/${f}`);
    if (f === 'index.html') main = e;
    text += `${e.text}\n`;
  }
  return { ...main, url: `https://${site}.example/`, text, word_count: wordCount(text), facts: factsFrom(text, `https://${site}.example/`) };
}

test('U11 guardrail accepts a first line that quotes the source', () => {
  const r = guard.checkFirstLine('I saw that Northwind Freight opened a second distribution hub in Leeds this year.', ['Northwind Freight opened a second distribution hub in Leeds this year.']);
  assert.equal(r.ok, true);
  assert.ok(r.sharedWords >= 5);
});

test('U12 guardrail rejects invented funding, changed numbers, unsupported rankings and long lines', () => {
  const src = ['Kestrel Foods is hiring 6 warehouse supervisors for its Bristol site.'];
  assert.match(guard.checkFirstLine('Congrats on your Series A, Kestrel Foods is hiring 6 warehouse supervisors for its Bristol site.', src).reasons.join(), /unsupported_claim:series round/);
  assert.match(guard.checkFirstLine('Kestrel Foods is hiring 60 warehouse supervisors for its Bristol site.', src).reasons.join(), /number_not_in_source:60/);
  assert.match(guard.checkFirstLine('Kestrel Foods, the market leader, is hiring 6 warehouse supervisors for its Bristol site.', src).reasons.join(), /market leader/);
  assert.match(guard.checkFirstLine('Hope you are well.', src).reasons.join(), /not_grounded/);
  assert.match(guard.checkFirstLine(`${'word '.repeat(29)}`, src).reasons.join(), /too_long:29/);
});

test('U13 built-in ICP rules: clear site gives high confidence, an empty JavaScript shell gives low confidence', () => {
  const bd = icpRules.infer(profileOf('brightdesk'), 'United Kingdom');
  assert.equal(bd.category, 'support_software');
  assert.ok(bd.confidence >= 0.7);
  assert.equal(bd.pain_points.length, 3);
  const spa = icpRules.infer(profileOf('nimbus-app'), 'United Kingdom');
  assert.ok(spa.confidence < 0.5);
});

test('U14 ICP validation rejects incomplete LLM output and normalisation adds the operator region', () => {
  assert.match(icpAgent.validate({ product: 'x', industry: 'y', company_size_bucket: '9-99' }), /company_size_bucket/);
  assert.match(icpAgent.validate({ product: 'x', industry: 'y', company_size_bucket: '11-50', target_geographies: ['UK'], buyer_roles: ['CEO'], pain_points: ['a', 'b'], messaging_angle: 'z' }), /exactly 3/);
  const n = icpAgent.normalize({ product: 'p', industry: 'SaaS, Retail', buyer_roles: 'CEO, CTO', pain_points: ['a', 'b', 'c'], company_size_buckets: ['11-50', 'bad'] }, 'Germany');
  assert.deepEqual(n.target_geographies, ['Germany']);
  assert.deepEqual(n.buyer_roles, ['CEO', 'CTO']);
  assert.deepEqual(n.company_size_buckets, ['11-50']);
});

test('U15 built-in copywriter meets the email recipe for 200 sandbox leads (subject 4-7 words, body 120-160 words, grounded first line, no unsupported claims)', () => {
  const profile = profileOf('brightdesk');
  const icp = icpAgent.normalize(icpRules.infer(profile, 'United Kingdom'), 'United Kingdom');
  const campaign = { campaign_id: 'c', icp_definition: icp, website_profile: profile, cadence_config: { gaps: [3, 4, 7] } };
  const seller = copyAgent.sellerContext(campaign);
  const leads = world.generateLeads({ icp, region: 'United Kingdom', count: 200, seed: 'u15' });
  leads.forEach((l, i) => {
    l.lead_id = `lead-${i}`;
    const s = copyAgent.builtin({ lead: l, campaign, icp, seller, sender: 'Test Sender', count: 3 });
    const sw = wordCount(s.subject); const bw = wordCount(s.body);
    assert.ok(sw >= 4 && sw <= 7, `subject ${s.subject}`);
    assert.ok(bw >= 120 && bw <= 160, `body has ${bw} words`);
    assert.ok(wordCount(s.first_line) <= 28);
    assert.equal(s.followups.length, 3);
    assert.ok(s.grounded);
    assert.ok(s.body.includes(s.first_line));
    assert.deepEqual(guard.unsupportedClaims(s.body, [...l.research.map((r) => r.text), seller.text]), []);
  });
});

test('U16 when a lead has no facts the copywriter uses a neutral opening and marks it not grounded', () => {
  const profile = profileOf('routewise');
  const icp = icpAgent.normalize(icpRules.infer(profile, 'United States'), 'United States');
  const campaign = { campaign_id: 'c', icp_definition: icp, website_profile: profile, cadence_config: { gaps: [2, 5] } };
  const lead = { lead_id: 'x', first_name: 'Sam', last_name: 'Lee', company_name: 'Acme Haulage', industry: 'Logistics', country: 'United States', research: [] };
  const s = copyAgent.builtin({ lead, campaign, icp, seller: copyAgent.sellerContext(campaign), sender: 'S', count: 2 });
  assert.equal(s.grounded, false);
  assert.equal(s.first_line, 'I came across Acme Haulage while researching logistics companies in the United States.');
});

test('U17 reply rules classify the sandbox reply texts and flag unsubscribes and complaints', () => {
  const r1 = replyRules.classify('Please remove me from your mailing list.');
  assert.equal(r1.label, 'not_interested'); assert.equal(r1.unsubscribe, true);
  const r2 = replyRules.classify('This is spam. Stop emailing me or I will report you.');
  assert.equal(r2.complaint, true); assert.equal(r2.unsubscribe, true);
  const r3 = replyRules.classify('Automatic reply: I am on annual leave and will reply when I am back next week.');
  assert.equal(r3.label, 'ooo');
  const r4 = replyRules.classify('qwerty zxcv');
  assert.equal(r4.label, 'unknown'); assert.ok(r4.confidence < 0.5);
});

test('U18 suggested call slots fall on the next two working days in the prospect time zone', () => {
  const s = replyAgent.slots('United Kingdom', new Date('2026-12-18T10:00:00Z')); // a Friday
  assert.match(s.text, /^Monday 21 December at 11:00 or Tuesday 22 December at 15:00/);
  assert.equal(replyAgent.timeZoneFor('United States'), 'America/New_York');
});

test('U19 LLM JSON parsing tolerates code fences and surrounding text', () => {
  assert.deepEqual(llm.parseJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(llm.parseJson('Sure! {"label":"interested"} hope this helps'), { label: 'interested' });
  assert.equal(llm.parseJson('no json here'), null);
});

test('U20 LLM copy validation enforces word limits and follow-up count', () => {
  const val = copyAgent.validateLlm(2);
  const body = `Hi Ana,\n\nI saw that Acme opened a new office in Leeds this spring. ${'word '.repeat(120)}`;
  assert.equal(val({ subject: 'Too short', first_line: 'I saw that Acme opened a new office in Leeds this spring.', body, cta_text: 'call', followups: ['a', 'b'] }), 'subject must be 4-7 words (it has 2)');
  assert.match(val({ subject: 'A good subject for Acme', first_line: 'I saw that Acme opened a new office in Leeds this spring.', body: 'Hi Ana, short', cta_text: 'call', followups: ['a', 'b'] }), /body must be 120-160/);
});
