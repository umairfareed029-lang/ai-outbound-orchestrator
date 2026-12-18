'use strict';
const { setupEnv } = require('../helpers');
setupEnv('unit-connectors');
const test = require('node:test');
const assert = require('node:assert/strict');
const apollo = require('../../server/connectors/apollo');
const instantly = require('../../server/connectors/instantly');
const ampleleads = require('../../server/connectors/ampleleads');
const mv = require('../../server/connectors/millionverifier');

const ICP = { buyer_roles: ['Head of Customer Support', 'CX Manager'], company_size_buckets: ['11-50', '51-200'], target_geographies: ['United Kingdom'], seniorities: ['head'] };

test('U21 Apollo search parameters and the Apollo web search link are built from the ICP', () => {
  const q = apollo.buildSearch(ICP, 'United Kingdom');
  assert.deepEqual(q.organization_num_employees_ranges, ['11,50', '51,200']);
  assert.deepEqual(q.person_locations, ['United Kingdom']);
  const link = apollo.searchLink(ICP, 'United Kingdom');
  assert.ok(link.startsWith('https://app.apollo.io/#/people?'));
  assert.ok(link.includes('personTitles[]=Head%20of%20Customer%20Support'));
  assert.ok(link.includes('organizationNumEmployeesRanges[]=11%2C50'));
});

test('U22 MillionVerifier results map to valid / risky / invalid', () => {
  assert.equal(mv.mapResult('ok'), 'valid');
  assert.equal(mv.mapResult('catch_all'), 'risky');
  assert.equal(mv.mapResult('unknown'), 'risky');
  assert.equal(mv.mapResult('invalid'), 'invalid');
  assert.equal(mv.mapResult('disposable'), 'invalid');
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

test('U24 AmpleLeads export rows become normalised leads with provider descriptions as research', () => {
  const l = ampleleads.toLead({ first_name: 'Mike', last_name: 'B', email: 'mike@intempo.example', linkedin: 'http://www.linkedin.com/in/mb', title: 'CGO', employees_count: '2', company_name: 'Intempo', company_domain: 'intempo.example', company_short_description: 'We provide meaning and advocacy for consumers.' }, 'https://app.apollo.io/#/people?x');
  assert.equal(l.company_size_bucket, '1-10');
  assert.equal(l.company_website, 'https://intempo.example');
  assert.equal(l.research[0].kind, 'provider_description');
  assert.equal(l.source, 'ampleleads');
});
