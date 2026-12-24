'use strict';
// Error cases A-I from the engine design document, produced with the sandbox failure switches.
// Cases B and C concern Claude research, the lead source.
const { setupEnv, startApp, client, bootstrap, campaignBody, addInboxes, campaignInReview, startSending } = require('../helpers');
setupEnv('e2e-failures');
const test = require('node:test');
const assert = require('node:assert/strict');

let ctx; let call; let tok;
const fail = (f) => call('PATCH', '/settings', { token: tok.admin, body: { sandbox_failures: f } });
const camp = (id) => ctx.db.one('SELECT * FROM campaigns WHERE campaign_id = $1', [id]);
const job = (id, stage) => ctx.db.one('SELECT * FROM jobs WHERE campaign_id = $1 AND stage = $2', [id, stage]);

test.before(async () => { ctx = await startApp(); call = client(ctx.base); tok = await bootstrap(call); await addInboxes(call, tok.admin, 12, 60); });
test.after(async () => { await ctx.close(); });
test.afterEach(async () => { await fail({}); });

test('F-A website cannot be read: analysis fails with ICP templates and a notification', async () => {
  await fail({ scrape_fail: true });
  const c = (await call('POST', '/campaigns', { token: tok.owner, body: campaignBody(ctx.base) })).body.campaign;
  const r = await call('POST', `/campaigns/${c.campaign_id}/analyze`, { token: tok.owner });
  assert.equal(r.status, 422);
  assert.ok(r.body.error.details.templates.find((t) => t.key === 'support_software'));
  const n = (await call('GET', '/notifications', { token: tok.owner })).body.notifications;
  assert.ok(n.some((x) => x.kind === 'analysis_failed'));
});

test('F-B1 Claude research rate limit (429 twice): the fetch job backs off, retries and succeeds', async () => {
  await fail({ research_rate_limit: 2 });
  const id = await campaignInReview(ctx, call, tok.owner, { body: { max_leads: 10 } });
  const j = await job(id, 'fetch');
  assert.equal(j.status, 'done');
  assert.equal(j.result.failedAttempts, 2);
  // a successful batch resets the job's retry count, so only failures in a row count (DEF-20)
  assert.equal(j.retry_count, 0);
  assert.equal((await camp(id)).lead_count, 10);
});

test('F-B2 Claude research down: after three failed batches with no leads the campaign pauses with the reason', async () => {
  await fail({ research_down: true });
  const id = await campaignInReview(ctx, call, tok.owner, { body: { max_leads: 10 }, allowPaused: true });
  const j = await job(id, 'fetch');
  assert.equal(j.status, 'failed');
  assert.equal(j.retry_count, 2);
  assert.match(j.last_error, /no leads found after 3 attempts/);
  const c = await camp(id);
  assert.equal(c.status, 'paused');
  assert.match(c.paused_reason, /^Lead research failed: research: HTTP 529/);
  assert.equal(Number(await ctx.db.value('SELECT count(*) FROM leads WHERE campaign_id = $1', [id])), 0);
  assert.ok((await call('GET', '/notifications', { token: tok.owner })).body.notifications.some((n) => n.kind === 'campaign_paused'));
});

test('F-C Claude research runs dry: after three batches find nobody new the campaign continues with the partial list', async () => {
  await fail({ research_exhausted: true });
  const id = await campaignInReview(ctx, call, tok.owner, { body: { max_leads: 30 } });
  const j = await job(id, 'fetch');
  assert.equal(j.status, 'done');
  assert.deepEqual([j.result.found, j.result.target, j.result.stopped, j.result.batches], [10, 30, 'exhausted', 4]);
  assert.equal((await camp(id)).lead_count, 10);
  assert.ok((await call('GET', '/notifications', { token: tok.owner })).body.notifications.some((n) => n.kind === 'research_exhausted'));
});

test('F-D too many risky addresses: risky ones are checked again once, then the campaign pauses for review', async () => {
  await fail({ verify_high_risky: true });
  const id = await campaignInReview(ctx, call, tok.owner, { body: { max_leads: 40 }, allowPaused: true });
  const j = await job(id, 'verify');
  assert.equal(j.result.reverified, true);
  const c = await camp(id);
  assert.equal(c.status, 'paused');
  assert.match(c.paused_reason, /of addresses are risky/);
  assert.ok(Number(await ctx.db.value(`SELECT count(*) FROM leads WHERE campaign_id = $1 AND verification_result = 'dns_unknown'`, [id])) > 12);
  // after the operator resumes, copy is written for valid addresses only
  await fail({});
  await call('POST', `/campaigns/${id}/resume`, { token: tok.owner });
  await ctx.jobs.drain({ until: async () => (await camp(id)).stage === 'review' });
  const bad = Number(await ctx.db.value(`SELECT count(*) FROM email_sequences s JOIN leads l USING (lead_id) WHERE l.campaign_id = $1 AND l.verification_status <> 'valid'`, [id]));
  assert.equal(bad, 0);
});

test('F-E Instantly upload fails once: the launch job retries and no lead is uploaded twice', async () => {
  const id = await campaignInReview(ctx, call, tok.owner, { body: { max_leads: 15 } });
  await fail({ instantly_fail_once: 1 });
  await startSending(ctx, call, tok.owner, id);
  const j = await job(id, 'launch');
  assert.equal(j.status, 'done');
  assert.equal(j.retry_count, 1);
  const c = await camp(id);
  assert.equal(c.stage, 'sending');
  const dupes = Number(await ctx.db.value(`SELECT count(*) FROM (SELECT external_lead_id FROM leads WHERE campaign_id = $1 AND external_lead_id IS NOT NULL GROUP BY 1 HAVING count(*) > 1) x`, [id]));
  assert.equal(dupes, 0);
  await call('POST', `/campaigns/${id}/pause`, { token: tok.owner, body: {} });
});

test('F-F bounce spike: the campaign pauses automatically and the worst inbox is quarantined', async () => {
  const id = await campaignInReview(ctx, call, tok.owner, { body: { max_leads: 60 } });
  await startSending(ctx, call, tok.owner, id);
  await fail({ bounce_spike: true });
  await call('POST', '/sandbox/advance-day', { token: tok.owner, body: { days: 1 } });
  const c = await camp(id);
  assert.equal(c.status, 'paused');
  assert.match(c.paused_reason, /Bounce rate/);
  assert.ok(Number(await ctx.db.value(`SELECT count(*) FROM inboxes WHERE warmup_stage = 'paused' AND campaign_id = $1`, [id])) >= 1);
  const n = (await call('GET', '/notifications', { token: tok.owner })).body.notifications;
  assert.ok(n.some((x) => x.kind === 'campaign_paused' && x.level === 'critical'));
  const sentBefore = Number(await ctx.db.value('SELECT count(*) FROM sends WHERE campaign_id = $1', [id]));
  await call('POST', '/sandbox/advance-day', { token: tok.owner, body: { days: 1 } });
  assert.equal(Number(await ctx.db.value('SELECT count(*) FROM sends WHERE campaign_id = $1', [id])), sentBefore);
});

test('F-F2 a spam complaint pauses the campaign and quarantines the inbox that sent to the complainer (DEF-13)', async () => {
  const id = await campaignInReview(ctx, call, tok.owner, { body: { max_leads: 60 } });
  await startSending(ctx, call, tok.owner, id);
  // the setup day must not trip a limit by chance (random sandbox bounces), so the limits are relaxed for that day
  // only; the test then sets a fixed state and restores the limits before the check (DEF-18)
  await call('PATCH', '/settings', { token: tok.admin, body: { bounce_pause_rate: 0.2, complaint_pause_rate: 0.05 } });
  await call('POST', '/sandbox/advance-day', { token: tok.owner, body: { days: 1 } });
  await call('PATCH', '/settings', { token: tok.admin, body: { bounce_pause_rate: 0.05, complaint_pause_rate: 0.001 } });
  assert.equal((await camp(id)).status, 'running');
  const used = await ctx.db.query(`SELECT inbox_id, count(*)::int AS n FROM sends WHERE campaign_id = $1 GROUP BY inbox_id ORDER BY n DESC`, [id]);
  assert.ok(used.length >= 2, 'needs at least two sending inboxes');
  const [a, b] = used;
  // fixed state: inbox A has the only bounce (well under 5%); the complaint comes from a lead that inbox B wrote to
  await ctx.db.query('UPDATE sends SET bounced = false, complaint = false WHERE campaign_id = $1', [id]);
  await ctx.db.query(`UPDATE sends SET bounced = true WHERE send_id = (SELECT send_id FROM sends WHERE inbox_id = $1 AND campaign_id = $2 LIMIT 1)`, [a.inbox_id, id]);
  const lead = await ctx.db.one(`SELECT l.email FROM sends s JOIN leads l ON l.lead_id = s.lead_id WHERE s.inbox_id = $1 AND s.campaign_id = $2 LIMIT 1`, [b.inbox_id, id]);
  const c = await camp(id);
  const token = require('../../server/config').getSecrets().webhookToken;
  const r = await call('POST', '/webhooks/instantly', { headers: { 'X-AIOBO-Token': token }, body: { event_type: 'reply_received', timestamp: new Date().toISOString(), campaign_id: c.external_campaign_id, lead_email: lead.email, email_account: 'x@seller.example', email_id: 'complaint-1', reply_subject: 'Re: hello', reply_text: 'This is spam. I never signed up and I am reporting you.' } });
  assert.equal(r.status, 202);
  const out = await require('../../server/services/deliverability').evaluateCampaign(id);
  assert.equal(out.paused, true);
  const after = await camp(id);
  assert.equal(after.status, 'paused');
  assert.match(after.paused_reason, /Spam complaint rate/);
  const paused = await ctx.db.query(`SELECT inbox_id, quarantine_reason FROM inboxes WHERE warmup_stage = 'paused' AND campaign_id = $1`, [id]);
  assert.deepEqual(paused.map((x) => x.inbox_id), [b.inbox_id]);
  assert.match(paused[0].quarantine_reason, /Spam complaint rate/);
});

test('F-F3 when every inbox of a sending campaign is quarantined the campaign pauses with a clear reason (DEF-16)', async () => {
  const id = await campaignInReview(ctx, call, tok.owner, { body: { max_leads: 20 } });
  await startSending(ctx, call, tok.owner, id);
  await ctx.db.query(`UPDATE inboxes SET warmup_stage = 'paused', state = 'paused', quarantine_reason = 'test' WHERE campaign_id = $1`, [id]);
  const out = await require('../../server/services/deliverability').evaluateCampaign(id);
  assert.equal(out.paused, true);
  const c = await camp(id);
  assert.equal(c.status, 'paused');
  assert.match(c.paused_reason, /sending inbox(es)? of this campaign (is|are) quarantined/);
});

test('F-G LinkedIn throttled: queued touches move back 24 hours and the owner is warned', async () => {
  const id = await campaignInReview(ctx, call, tok.owner, { body: { max_leads: 10 } });
  await startSending(ctx, call, tok.owner, id);
  await fail({ linkedin_throttle: true });
  await call('POST', '/sandbox/advance-day', { token: tok.owner, body: { days: 1 } });
  await call('POST', '/sandbox/advance-day', { token: tok.owner, body: { days: 1 } });
  const t = await ctx.db.query(`SELECT status, last_error, due_at FROM linkedin_touches WHERE campaign_id = $1`, [id]);
  assert.ok(t.length > 0);
  assert.equal(t.filter((x) => x.status === 'sent').length, 0);
  assert.ok(t.some((x) => /429/.test(x.last_error || '')));
  assert.ok((await call('GET', '/notifications', { token: tok.owner })).body.notifications.some((n) => n.kind === 'linkedin_throttled'));
  await fail({});
  for (let i = 0; i < 3; i++) await call('POST', '/sandbox/advance-day', { token: tok.owner, body: { days: 1 } });
  assert.ok(Number(await ctx.db.value(`SELECT count(*) FROM linkedin_touches WHERE campaign_id = $1 AND status = 'sent'`, [id])) > 0);
  await call('POST', `/campaigns/${id}/pause`, { token: tok.owner, body: {} });
});

test('F-R crash recovery: a job left "running" by a crash is run again without duplicating leads', async () => {
  const c = (await call('POST', '/campaigns', { token: tok.owner, body: campaignBody(ctx.base, 'cartpulse', { max_leads: 20 }) })).body.campaign;
  await call('POST', `/campaigns/${c.campaign_id}/analyze`, { token: tok.owner });
  // simulate a crash in the middle of the fetch stage: leads partly inserted, job stuck in "running"
  await ctx.db.query(`UPDATE campaigns SET status = 'running', stage = 'sourcing', launched_at = now() WHERE campaign_id = $1`, [c.campaign_id]);
  const pipeline = require('../../server/services/pipeline');
  const world = require('../../server/sandbox/world');
  const fresh = await camp(c.campaign_id);
  await pipeline.insertLeads(fresh, world.generateLeads({ icp: fresh.icp_definition, region: fresh.region, count: 8, seed: c.campaign_id, source: 'research' }));
  await ctx.db.query(`INSERT INTO jobs(campaign_id, stage, idempotency_key, status, started_at) VALUES ($1,'fetch',$2,'running', now())`, [c.campaign_id, `${c.campaign_id}:fetch`]);
  await ctx.jobs.recover();
  await ctx.jobs.drain({ until: async () => (await camp(c.campaign_id)).stage === 'review' });
  const n = Number(await ctx.db.value('SELECT count(*) FROM leads WHERE campaign_id = $1', [c.campaign_id]));
  const distinct = Number(await ctx.db.value('SELECT count(DISTINCT lower(email)) FROM leads WHERE campaign_id = $1', [c.campaign_id]));
  assert.equal(n, distinct);
  assert.ok(n <= 20);
});
