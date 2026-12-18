'use strict';
const { setupEnv } = require('../helpers');
setupEnv('unit-core');
const test = require('node:test');
const assert = require('node:assert/strict');
const text = require('../../server/utils/text');
const csv = require('../../server/utils/csv');
const v = require('../../server/utils/validate');
const { encrypt, decrypt } = require('../../server/utils/crypto');
const normalize = require('../../server/connectors/normalize');
const leadCsv = require('../../server/services/leadCsv');
const allocation = require('../../server/services/allocation');

test('U01 longest common run finds shared consecutive words, ignoring case and punctuation', () => {
  const r = text.longestCommonRun('I saw that Northwind Freight opened a second hub!', 'Northwind Freight opened a second distribution hub in Leeds.');
  assert.equal(r.length, 5);
  assert.equal(r.phrase, 'northwind freight opened a second');
});

test('U02 quoted original message is stripped from a reply', () => {
  const t = 'Sounds good, call me.\n\nOn Tue, 9 Dec 2026 at 10:14, Umair <u@x.example> wrote:\n> Hi there';
  assert.equal(text.stripQuoted(t), 'Sounds good, call me.');
});

test('U03 CSV round trip keeps commas, quotes and new lines; formula cells are neutralised', () => {
  const out = csv.stringify(['a', 'b'], [{ a: 'x, "y"', b: 'line1\nline2' }, { a: '=HYPERLINK("x")', b: 2 }]);
  const back = csv.parse(out);
  assert.deepEqual(back.header, ['a', 'b']);
  assert.equal(back.records[0].a, 'x, "y"');
  assert.equal(back.records[0].b, 'line1\nline2');
  assert.equal(back.records[1].a, "'=HYPERLINK(\"x\")");
});

test('U04 provider secrets are encrypted with AES-256-GCM and tampering is detected', () => {
  const blob = encrypt('sk-test-123');
  assert.match(blob, /^v1:/);
  assert.ok(!blob.includes('sk-test-123'));
  assert.equal(decrypt(blob), 'sk-test-123');
  const parts = blob.split(':');
  parts[3] = Buffer.from('tampered').toString('base64');
  assert.throws(() => decrypt(parts.join(':')));
});

test('U05 cadence validation accepts 2-4 gaps of 1-30 days only', () => {
  assert.deepEqual(v.cadence('3, 4, 7'), [3, 4, 7]);
  assert.throws(() => v.cadence('3'), /2 to 4/);
  assert.throws(() => v.cadence('1,2,3,4,5'), /2 to 4/);
  assert.throws(() => v.cadence('3, x'), /whole numbers/);
  assert.throws(() => v.cadence('0, 4'), /between 1 and 30/);
  assert.throws(() => v.cadence('3, 31'), /between 1 and 30/);
});

test('U06 URL, email, password and schedule validation', () => {
  assert.equal(v.url('example.com', 'Site'), 'https://example.com/');
  assert.throws(() => v.url('not a url', 'Site'));
  assert.throws(() => v.url('ftp://example.com', 'Site'));
  assert.equal(v.email('A@B.co'), 'a@b.co');
  assert.throws(() => v.email('a@b'));
  assert.throws(() => v.password('short1'), /at least 8/);
  assert.throws(() => v.password('lettersonly'), /letters and numbers/);
  assert.throws(() => v.schedule({ timezone: 'Mars/Base', days: [1] }), /Time zone/);
  assert.throws(() => v.schedule({ timezone: 'Europe/London', days: [1], from: '17:00', to: '09:00' }), /end after/);
  assert.throws(() => v.int('10001', 'Max leads', { min: 1, max: 10000 }), /between 1 and 10000/);
  assert.throws(() => v.int('2.5', 'Max leads', { min: 1, max: 10000 }), /whole number/);
});

test('U07 lead normalisation: size buckets, emails, URLs and full names', () => {
  assert.equal(normalize.sizeBucket(7), '1-10');
  assert.equal(normalize.sizeBucket('51'), '51-200');
  assert.equal(normalize.sizeBucket(1001), '1000+');
  const l = normalize.lead({ full_name: 'Ana Maria Lopez', email: ' Ana@Acme.Example ', company_website: 'acme.example', company_size_bucket: 120 });
  assert.equal(l.first_name, 'Ana');
  assert.equal(l.last_name, 'Maria Lopez');
  assert.equal(l.email, 'ana@acme.example');
  assert.equal(l.company_website, 'https://acme.example/');
  assert.equal(l.company_size_bucket, '51-200');
  assert.equal(normalize.lead({ first_name: 'x', email: 'not-an-email' }).email, null);
});

test('U08 lead CSV import reports row errors and export uses the engine document columns', () => {
  const { leads, errors } = leadCsv.importCsv('first_name,last_name,email\nAna,Lopez,ana@acme.example\nBen,,bad-email\nAna,L,ana@acme.example\n,X,x@y.example\n');
  assert.equal(leads.length, 1);
  assert.deepEqual(errors.map((e) => e.row), [3, 4, 5]);
  assert.equal(leadCsv.importCsv('name,phone\nA,1').errors.length, 2);
  const out = leadCsv.exportCsv([{ lead_id: '1', first_name: 'Ana', email: 'a@b.example', sequence: { subject: 'Hi', first_line: 'x', body: 'y', followups: ['f'] } }]);
  const header = out.split('\r\n')[0].split(',');
  assert.equal(header.length, 24);
  assert.ok(header.includes('email_verification_status') && header.includes('ai_generated_followups'));
});

test('U09 inbox allocation formula from the engine document', () => {
  assert.deepEqual(allocation.requirement({ leads: 1000, days: 10, perInbox: 30, buffer: 0.2 }), { requiredDaily: 100, requiredInboxes: 4, withBuffer: 5 });
  assert.deepEqual(allocation.requirement({ leads: 5000, days: 10, perInbox: 40, buffer: 0.2 }), { requiredDaily: 500, requiredInboxes: 13, withBuffer: 16 });
});

test('U10 warmup limits: 10/day in week 1, 20/day in week 2, full limit after; throttled halves; paused sends nothing', () => {
  const s = { warmup_week1_limit: 10, warmup_week2_limit: 20 };
  const now = new Date('2026-12-17T09:00:00Z');
  const inbox = (days, stage = 'warmup', state = 'active') => ({ warmup_started_at: new Date(now - days * 86400000), warmup_stage: stage, state, daily_limit: 40 });
  assert.equal(allocation.effectiveLimit(inbox(0), now, s), 10);
  assert.equal(allocation.effectiveLimit(inbox(6), now, s), 10);
  assert.equal(allocation.effectiveLimit(inbox(7), now, s), 20);
  assert.equal(allocation.effectiveLimit(inbox(15, 'normal'), now, s), 40);
  assert.equal(allocation.effectiveLimit(inbox(15, 'throttled'), now, s), 20);
  assert.equal(allocation.effectiveLimit(inbox(15, 'paused'), now, s), 0);
  assert.equal(allocation.effectiveLimit(inbox(15, 'normal', 'paused'), now, s), 0);
});
