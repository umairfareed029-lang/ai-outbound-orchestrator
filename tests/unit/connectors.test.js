'use strict';
const { setupEnv } = require('../helpers');
setupEnv('unit-connectors');
const test = require('node:test');
const assert = require('node:assert/strict');
const instantly = require('../../server/connectors/instantly');
const research = require('../../server/connectors/research');
const rules = require('../../server/connectors/emailRules');
const emailcheck = require('../../server/connectors/emailcheck');

const ICP = { product: 'Help desk software', industry: 'E-commerce', target_industries: ['E-commerce'], buyer_roles: ['Head of Customer Support', 'CX Manager'], company_size_buckets: ['11-50', '51-200'], target_geographies: ['United Kingdom'], pain_points: ['Slow replies'], seniorities: ['head'] };

test('U21 Claude research request: web search and web fetch tools, the region as search location, the ICP brief and the exclude list', () => {
  const b = research.requestBody({ icp: ICP, region: 'United Kingdom', count: 10, exclude: ['shop0.example'] });
  assert.equal(b.model, 'claude-sonnet-5-5');
  assert.deepEqual(b.tools.map((t) => t.type), ['web_search_20250305', 'web_fetch_20250910']);
  assert.equal(b.tools[0].max_uses, 8);
  assert.deepEqual(b.tools[0].user_location, { type: 'approximate', country: 'GB' });
  assert.equal(b.tools[1].citations.enabled, true);
  assert.match(b.system, /Never invent a person, a job title, an email address, a URL or a fact/);
  assert.match(b.messages[0].content, /Find 10 people/);
  assert.match(b.messages[0].content, /"buyer_roles":\["Head of Customer Support","CX Manager"\]/);
  assert.match(b.messages[0].content, /already found\): shop0\.example/);
  // Europe is not one country, so no search location is sent
  assert.equal(research.requestBody({ icp: ICP, region: 'Europe', count: 5, exclude: [] }).tools[0].user_location, undefined);
});

test('U22 free email checks: format, role, free-mail and disposable addresses, mail server, and how the address was found', () => {
  const c = (email, confidence, mail = 'mx') => rules.classify({ email, confidence, mail });
  assert.deepEqual(c('jane.doe@acme.example', 'published'), { status: 'valid', result: 'ok_published' });
  assert.deepEqual(c('jane.doe@acme.example', 'pattern'), { status: 'valid', result: 'ok_pattern' });
  assert.deepEqual(c('jane.doe@acme.example', undefined), { status: 'valid', result: 'ok_published' }); // imported by the owner
  assert.deepEqual(c('jane.doe@acme.example', 'guessed'), { status: 'risky', result: 'pattern_guess' });
  assert.deepEqual(c('info@acme.example', 'published'), { status: 'risky', result: 'role_address' });
  assert.deepEqual(c('jane@gmail.com', 'published'), { status: 'risky', result: 'free_mail' });
  assert.deepEqual(c('jane@mailinator.com', 'published'), { status: 'invalid', result: 'disposable' });
  assert.deepEqual(c('jane..doe@acme.example', 'published'), { status: 'invalid', result: 'bad_syntax' });
  assert.deepEqual(c('jane@acme.example', 'pattern', 'none'), { status: 'invalid', result: 'no_mail_server' });
  assert.deepEqual(c('jane@acme.example', 'pattern', 'a_only'), { status: 'risky', result: 'a_record_only' });
  assert.deepEqual(c('jane@acme.example', 'pattern', 'unknown'), { status: 'risky', result: 'dns_unknown' });
  // addresses are built from the company pattern with plain ASCII names
  assert.equal(rules.buildEmail('first.last', 'Zoë', "O'Brien-Hart", 'acme.example'), 'zoe.obrienhart@acme.example');
  assert.equal(rules.buildEmail('flast', 'Jane', 'Doe', 'acme.example'), 'jdoe@acme.example');
  assert.equal(rules.buildEmail('f.last', 'Jane', 'Doe', 'acme.example'), 'j.doe@acme.example');
  assert.equal(rules.buildEmail('first', 'Jane', '', 'acme.example'), 'jane@acme.example');
  assert.equal(rules.buildEmail('nonsense', 'Jane', 'Doe', 'acme.example'), null);
  assert.equal(rules.domainOf('https://www.Acme.example/about'), 'acme.example');
});

test('U23 Instantly campaign body: schedule days, one step per follow-up, per-lead copy in custom variables', () => {
  const b = instantly.campaignBody({ name: 'X', schedule: { timezone: 'Europe/London', days: [1, 2, 3, 4, 5], from: '09:00', to: '17:00' }, gaps: [3, 4, 7], inboxes: ['a@x.example'], dailyLimit: 60 });
  assert.equal(b.sequences[0].steps.length, 4);
  assert.equal(b.sequences[0].steps[0].variants[0].subject, '{{ai_subject}}');
  assert.equal(b.sequences[0].steps[3].variants[0].body, '{{ai_followup_3}}');
  assert.deepEqual(b.campaign_schedule.schedules[0].days, { 0: false, 1: true, 2: true, 3: true, 4: true, 5: true, 6: false });
  assert.equal(b.stop_on_reply, true);
  assert.equal(b.insert_unsubscribe_header, true);
  const lb = instantly.leadBody({ email: 'a@b.example', first_name: 'A', last_name: 'B' }, { subject: 'S', first_line: 'F', body: 'Hi A,\n\n<b>x</b>', followups: ['one', 'two'] });
  assert.equal(lb.custom_variables.ai_body, 'Hi A,<br/><br/>&lt;b&gt;x&lt;/b&gt;');
  assert.equal(lb.custom_variables.ai_followup_2, 'two');
  assert.equal(lb.personalization, 'F');
});

test('U24 Claude research output is kept only with evidence: unsourced people and unsupported facts are dropped, and each address records how it was found', () => {
  const blocks = [
    { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: 'furniture shops Leeds' } },
    { type: 'web_search_tool_result', tool_use_id: 's1', content: [{ type: 'web_search_result', url: 'https://www.shop0.example/team/', title: 'Team' }, { type: 'web_search_result', url: 'https://shop0.example/contact', title: 'Contact' }] },
    { type: 'server_tool_use', id: 's2', name: 'web_fetch', input: { url: 'https://shop0.example/about' } },
    { type: 'web_fetch_tool_result', tool_use_id: 's2', content: { type: 'web_fetch_result', url: 'https://shop0.example/about', content: { type: 'document', source: { type: 'text', media_type: 'text/plain', data: 'Shop 0 sells handmade furniture. Shop 0 opened a new showroom in Leeds in March and now employs 40 people.' } } } },
    { type: 'text', text: 'Done.', citations: [{ type: 'web_search_result_location', url: 'https://shop0.example/contact', cited_text: 'Email jane.doe@shop0.example for orders' }] },
  ];
  const ev = research.evidence(blocks);
  assert.ok(ev.seen.has('shop0.example/team') && ev.seen.has('shop0.example/about') && ev.seen.has('shop0.example/contact'));
  const base = { company_name: 'Shop 0', company_domain: 'shop0.example', person_source_url: 'https://shop0.example/team', employees: '40 staff' };
  const parsed = { leads: [
    { ...base, first_name: 'Alice', last_name: 'Archer', email_pattern: 'first.last', pattern_source_url: 'https://shop0.example/contact',
      facts: [{ text: 'Shop 0 opened a new showroom in Leeds in March and now employs 40 people.', source_url: 'https://shop0.example/about' },
        { text: 'Shop 0 opened a new showroom in Leeds in March and now employs 400 people.', source_url: 'https://shop0.example/about' },
        { text: 'Shop 0 raised a Series B round last month from three investors.', source_url: 'https://shop0.example/about' },
        { text: 'Shop 0 opened a new showroom in Leeds in March and now employs 40 people.', source_url: 'https://shop0.example/news' }] },
    { ...base, first_name: 'Ben', last_name: 'Brook', email: 'ben@shop0.example', email_source_url: 'https://shop0.example/team', email_pattern: 'unknown' },
    { ...base, first_name: 'Jon', last_name: 'Jones', email_pattern: 'first.last' }, // third person at the company
    { ...base, company_domain: 'shop1.example', first_name: 'Cara', last_name: 'Cole', email_pattern: 'flast', pattern_source_url: 'https://shop1.example/contact' },
    { ...base, company_domain: 'shop2.example', first_name: 'Ivy', last_name: 'Inman', person_source_url: 'https://shop2.example/team' },
    { ...base, company_domain: 'old.example', first_name: 'Ola', last_name: 'Old' },
    { ...base, company_domain: 'not a domain', first_name: 'Bad', last_name: 'Domain' },
  ] };
  const { leads, dropped } = research.toLeads(parsed, ev, { exclude: ['old.example'] });
  assert.deepEqual(leads.map((l) => [l.first_name, l.email, l.email_confidence]), [
    ['Alice', 'alice.archer@shop0.example', 'pattern'], ['Ben', 'ben@shop0.example', 'published'], ['Cara', 'ccole@shop1.example', 'guessed'],
  ]);
  // only the first fact is on the fetched page: a changed number, an invented claim and an unseen URL are dropped
  assert.equal(leads[0].research.length, 1);
  assert.equal(leads[0].company_size_bucket, '11-50');
  assert.equal(leads[0].search_link, 'https://shop0.example/team');
  assert.deepEqual(dropped, { unsourced_person: 1, bad_domain: 1, excluded: 1, unsupported_fact: 3, no_name: 0 });
  // the answer is the JSON written after the last tool call
  assert.equal(research.finalAnswer([...blocks, { type: 'text', text: '{"leads": []}' }]), 'Done.{"leads": []}');
  assert.deepEqual(research.parseJsonObject('Here you go:\n```json\n{"leads": []}\n```'), { leads: [] });
});

test('U25 email checker DNS: MX records, A-record fallback, a null MX, an unknown domain and a DNS timeout', async () => {
  const err = (code) => Object.assign(new Error(code), { code });
  const fake = {
    async resolveMx(d) {
      if (d === 'mx.example') return [{ exchange: 'mail.mx.example', priority: 10 }];
      if (d === 'nullmx.example') return [{ exchange: '', priority: 0 }];
      if (d === 'slow.example') throw err('ETIMEOUT');
      throw err('ENODATA');
    },
    async resolve4(d) { if (d === 'aonly.example') return ['192.0.2.1']; throw err('ENOTFOUND'); },
  };
  emailcheck.clearCache();
  assert.equal(await emailcheck.lookupMail('mx.example', fake), 'mx');
  assert.equal(await emailcheck.lookupMail('aonly.example', fake), 'a_only');
  assert.equal(await emailcheck.lookupMail('nullmx.example', fake), 'none');
  assert.equal(await emailcheck.lookupMail('gone.example', fake), 'none');
  assert.equal(await emailcheck.lookupMail('slow.example', fake), 'unknown');
  emailcheck.clearCache();
});
