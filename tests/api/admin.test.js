'use strict';
const { setupEnv, startApp, client, bootstrap, addInboxes, campaignInReview } = require('../helpers');
const dataDir = setupEnv('api-admin');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let ctx; let call; let tok;
test.before(async () => { ctx = await startApp(); call = client(ctx.base); tok = await bootstrap(call); });
test.after(async () => { await ctx.close(); });

test('M01 a provider cannot go live without a credential; saved keys are encrypted at rest and never returned', async () => {
  const no = await call('POST', '/providers/connect', { token: tok.admin, body: { provider: 'research', mode: 'live' } });
  assert.equal(no.status, 400);
  const r = await call('POST', '/providers/connect', { token: tok.admin, body: { provider: 'research', mode: 'live', secret: 'sk-ant-secret-key-1234', test: false } });
  assert.equal(r.status, 200);
  assert.equal(r.body.provider.secret_hint, '••••1234');
  const raw = await ctx.db.one(`SELECT secret_enc FROM providers WHERE provider = 'research'`);
  assert.ok(!raw.secret_enc.includes('sk-ant-secret-key'));
  const list = (await call('GET', '/providers', { token: tok.admin })).text;
  assert.ok(!list.includes('sk-ant-secret-key'));
  // research settings are validated
  const badCfg = await call('POST', '/providers/connect', { token: tok.admin, body: { provider: 'research', mode: 'sandbox', config: { leadsPerBatch: 100 }, test: false } });
  assert.equal(badCfg.status, 400);
  const back = await call('POST', '/providers/connect', { token: tok.admin, body: { provider: 'research', mode: 'sandbox', test: false } });
  assert.equal(back.body.provider.mode, 'sandbox');
  assert.equal(back.body.provider.has_secret, true);
});

test('M02 a live provider that cannot be reached is marked as an error with the reason', async () => {
  const r = await call('POST', '/providers/connect', { token: tok.admin, body: { provider: 'research', mode: 'live', secret: 'x', config: { baseUrl: 'http://127.0.0.1:9' } } });
  assert.equal(r.body.test.ok, false);
  assert.equal(r.body.provider.status, 'error');
  await call('POST', '/providers/connect', { token: tok.admin, body: { provider: 'research', mode: 'sandbox', test: false } });
});

test('M03 settings are validated and only administrators can change them', async () => {
  assert.equal((await call('PATCH', '/settings', { token: tok.admin, body: { bounce_pause_rate: 5 } })).status, 400);
  assert.equal((await call('PATCH', '/settings', { token: tok.admin, body: { unknown_key: 1 } })).status, 400);
  assert.equal((await call('PATCH', '/settings', { token: tok.admin, body: { sandbox_failures: { hack: true } } })).status, 400);
  const ok = await call('PATCH', '/settings', { token: tok.admin, body: { bounce_pause_rate: 0.04, sender_name: 'Test Sender' } });
  assert.equal(ok.body.settings.bounce_pause_rate, 0.04);
  assert.equal((await call('PATCH', '/settings', { token: tok.owner, body: { bounce_pause_rate: 0.04 } })).status, 403);
});

test('M04 inbox pool: add, reject duplicates and bad addresses, pause and resume (quarantined inboxes warm up again)', async () => {
  const r = await call('POST', '/inboxes', { token: tok.admin, body: { emails: 'a@seller.example\nb@seller.example', daily_limit: 25, age_days: 3 } });
  assert.deepEqual(r.body.created, ['a@seller.example', 'b@seller.example']);
  const dup = await call('POST', '/inboxes', { token: tok.admin, body: { emails: 'a@seller.example' } });
  assert.deepEqual(dup.body.skipped, ['a@seller.example']);
  assert.equal((await call('POST', '/inboxes', { token: tok.admin, body: { emails: 'nope' } })).status, 400);
  const list = (await call('GET', '/inboxes', { token: tok.owner })).body.inboxes;
  const a = list.find((i) => i.email_address === 'a@seller.example');
  assert.equal(a.warmup_stage, 'warmup');
  assert.equal(a.today_limit, 10);
  await ctx.db.query(`UPDATE inboxes SET warmup_stage = 'paused', state = 'paused', quarantine_reason = 'test' WHERE inbox_id = $1`, [a.inbox_id]);
  const res = await call('PATCH', `/inboxes/${a.inbox_id}`, { token: tok.admin, body: { action: 'resume' } });
  assert.equal(res.body.inbox.warmup_stage, 'warmup');
  assert.equal(res.body.inbox.state, 'active');
});

test('M05 GDPR erasure deletes every record of the person and keeps only a hash on the suppression list', async () => {
  await addInboxes(call, tok.admin, 2, 30);
  const id = await campaignInReview(ctx, call, tok.owner, { body: { max_leads: 10 } });
  const lead = await ctx.db.one(`SELECT * FROM leads WHERE campaign_id = $1 AND verification_status = 'valid' LIMIT 1`, [id]);
  const r = await call('POST', '/compliance/erase', { token: tok.admin, body: { email: lead.email } });
  assert.equal(r.body.leadsDeleted, 1);
  assert.equal(Number(await ctx.db.value('SELECT count(*) FROM leads WHERE lower(email) = $1', [lead.email])), 0);
  assert.equal(Number(await ctx.db.value('SELECT count(*) FROM email_sequences WHERE lead_id = $1', [lead.lead_id])), 0);
  assert.equal(Number(await ctx.db.value('SELECT count(*) FROM audit_logs WHERE entity_id = $1', [lead.lead_id])), 0);
  const sup = await ctx.db.one('SELECT email, reason FROM suppression_list WHERE email_hash = $1', [require('../../server/services/compliance').hashOf(lead.email)]);
  assert.deepEqual(sup, { email: null, reason: 'gdpr_erasure' });
  const dump = JSON.stringify(await ctx.db.query('SELECT * FROM audit_logs'));
  assert.ok(!dump.includes(lead.email));
});

test('M06 retention purges lead CSV snapshots older than the retention period', async () => {
  const files = await ctx.db.query('SELECT * FROM stored_files WHERE purged_at IS NULL');
  assert.ok(files.length >= 2);
  await ctx.db.query(`UPDATE stored_files SET created_at = now() - interval '120 days' WHERE file_id = $1`, [files[0].file_id]);
  const r = await call('POST', '/compliance/retention', { token: tok.admin });
  assert.equal(r.body.filesPurged, 1);
  assert.ok(!fs.existsSync(path.join(dataDir, files[0].path)));
  assert.ok(fs.existsSync(path.join(dataDir, files[1].path)));
});

test('M07 unknown API routes return JSON 404 and invalid JSON returns 400', async () => {
  assert.equal((await call('GET', '/no-such-thing', { token: tok.admin })).status, 404);
  const res = await fetch(`${ctx.base}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad json' });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.code, 'bad_json');
});

test('M08 security headers are set on every response', async () => {
  const res = await fetch(`${ctx.base}/api/v1/health`);
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-powered-by'), null);
});
