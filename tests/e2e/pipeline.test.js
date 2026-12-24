'use strict';
// End-to-end run in sandbox mode: website -> ICP -> leads (Claude research) -> free email checks ->
// copy -> approval -> inbox allocation -> sending over simulated days -> replies -> completion.
const { setupEnv, startApp, client, bootstrap, campaignBody } = require('../helpers');
setupEnv('e2e-pipeline');
const test = require('node:test');
const assert = require('node:assert/strict');

let ctx; let call; let tok; let id; let reports = [];
test.before(async () => {
  ctx = await startApp(); call = client(ctx.base); tok = await bootstrap(call);
  await call('POST', '/inboxes', { token: tok.admin, body: { emails: 'old1@seller.example\nold2@seller.example', daily_limit: 30, age_days: 60 } });
  await call('POST', '/inboxes', { token: tok.admin, body: { emails: 'new1@seller.example', daily_limit: 30, age_days: 0 } });
});
test.after(async () => { await ctx.close(); });

test('E01 full pipeline from website to review with leads from Claude research', async () => {
  const c = await call('POST', '/campaigns', { token: tok.owner, body: campaignBody(ctx.base, 'brightdesk', { max_leads: 120, cadence: '2, 3', days_to_send: 3 }) });
  id = c.body.campaign.campaign_id;
  await call('POST', `/campaigns/${id}/analyze`, { token: tok.owner });
  await call('POST', `/campaigns/${id}/launch`, { token: tok.owner });
  await ctx.jobs.drain({ until: async () => (await ctx.db.one('SELECT stage FROM campaigns WHERE campaign_id = $1', [id])).stage === 'review' });
  const leads = await ctx.db.query('SELECT source, email, email_confidence, search_link, research, verification_status, verification_result FROM leads WHERE campaign_id = $1', [id]);
  const fetchJob = await ctx.db.one(`SELECT * FROM jobs WHERE campaign_id = $1 AND stage = 'fetch'`, [id]);
  // the research stage asks for batches of 25 until the 120 leads are found, without duplicates
  assert.equal(leads.length, 120);
  assert.equal(new Set(leads.map((l) => l.email)).size, 120);
  assert.ok(leads.every((l) => l.source === 'research' && l.email_confidence && l.search_link && l.research.length > 0));
  // as in the live connector, at most 2 people per company (company = email domain)
  const perDomain = {};
  for (const l of leads) perDomain[l.email.split('@')[1]] = (perDomain[l.email.split('@')[1]] || 0) + 1;
  assert.ok(Math.max(...Object.values(perDomain)) <= 2);
  assert.deepEqual([fetchJob.result.found, fetchJob.result.batches], [120, 5]);
  assert.equal(Number(await ctx.db.value(`SELECT count(*) FROM audit_logs WHERE campaign_id = $1 AND action = 'lead_research'`, [id])), 5);
  // free email checks: guessed patterns are risky, addresses whose domain has no mail server are invalid
  assert.ok(leads.filter((l) => l.email_confidence === 'guessed').every((l) => l.verification_status !== 'valid'));
  assert.ok(leads.filter((l) => l.verification_status === 'valid').every((l) => ['ok_pattern', 'ok_published'].includes(l.verification_result)));
  const files = await ctx.db.query('SELECT kind FROM stored_files WHERE campaign_id = $1 ORDER BY created_at', [id]);
  assert.deepEqual(files.map((f) => f.kind), ['raw_leads', 'verified_leads']);
  const audit = Number(await ctx.db.value(`SELECT count(*) FROM audit_logs WHERE campaign_id = $1 AND action IN ('copywriting','guardrail')`, [id]));
  const seqs = Number(await ctx.db.value('SELECT count(*) FROM email_sequences s JOIN leads l USING (lead_id) WHERE l.campaign_id = $1', [id]));
  assert.equal(audit, seqs * 2);
});

test('E02 approval, allocation (2 aged inboxes first) and launch', async () => {
  await call('POST', `/campaigns/${id}/sequences/approve`, { token: tok.owner, body: { all_grounded: true } });
  const plan = (await call('GET', `/campaigns/${id}/allocation`, { token: tok.owner })).body.plan;
  assert.equal(plan.requiredDaily, Math.ceil(plan.leads / 3));
  assert.equal(plan.withBuffer, Math.ceil(Math.ceil(plan.requiredDaily / 30) * 1.2));
  const r = await call('POST', `/campaigns/${id}/start-sending`, { token: tok.owner });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.plan.chosen.slice(0, 2).map((i) => i.email_address).sort(), ['old1@seller.example', 'old2@seller.example']);
  await ctx.jobs.drain({ until: async () => (await ctx.db.one('SELECT stage FROM campaigns WHERE campaign_id = $1', [id])).stage === 'sending' });
});

test('E03 simulated sending runs to completion without duplicates, within limits and on cadence', async () => {
  // a single sandbox spam complaint, or a chance cluster of random bounces, would (correctly) pause the campaign;
  // this test is about completion, so both limits are relaxed (the pause rules have their own tests, F-F to F-F3)
  await call('PATCH', '/settings', { token: tok.admin, body: { complaint_pause_rate: 0.05, bounce_pause_rate: 0.2 } });
  for (let d = 0; d < 30; d++) {
    const res = await call('POST', '/sandbox/advance-day', { token: tok.owner, body: { days: 1 } });
    assert.equal(res.status, 200, res.text);
    const r = res.body.reports[0];
    reports.push(r);
    const c = await ctx.db.one('SELECT status FROM campaigns WHERE campaign_id = $1', [id]);
    if (c.status === 'done') break;
  }
  const c = await ctx.db.one('SELECT status, stage FROM campaigns WHERE campaign_id = $1', [id]);
  assert.deepEqual([c.status, c.stage], ['done', 'completed']);
  // no lead receives the same step twice (also a unique constraint)
  assert.equal(Number(await ctx.db.value('SELECT count(*) FROM (SELECT lead_id, step FROM sends GROUP BY 1,2 HAVING count(*) > 1) x')), 0);
  // per-inbox daily limits respected (30 for aged inboxes, 10 during the first week)
  const perDay = await ctx.db.query(`SELECT i.email_address, i.warmup_started_at, date_trunc('day', s.sent_at) d, min(s.sent_at) first_at, count(*)::int n FROM sends s JOIN inboxes i USING (inbox_id) WHERE s.campaign_id = $1 GROUP BY 1,2,3`, [id]);
  for (const r of perDay) {
    const age = Math.floor((new Date(r.first_at) - new Date(r.warmup_started_at)) / 86400000);
    const limit = age < 7 ? 10 : age < 14 ? 20 : 30;
    assert.ok(r.n <= limit, `${r.email_address} sent ${r.n} on day ${age} (limit ${limit})`);
  }
  // follow-ups follow the cadence gaps (2 then 3 days; sending every day of the week)
  const gaps = await ctx.db.query(`SELECT s2.step, (date_trunc('day', s2.sent_at)::date - date_trunc('day', s1.sent_at)::date) AS gap
    FROM sends s1 JOIN sends s2 ON s2.lead_id = s1.lead_id AND s2.step = s1.step + 1 WHERE s1.campaign_id = $1`, [id]);
  for (const g of gaps) assert.ok(g.gap >= (g.step === 2 ? 2 : 3), `step ${g.step} gap ${g.gap}`);
  // every step stops after a reply, bounce or unsubscribe
  const after = Number(await ctx.db.value(`SELECT count(*) FROM sends s JOIN leads l USING (lead_id) JOIN reply_events r ON r.lead_id = l.lead_id
    WHERE s.campaign_id = $1 AND r.label NOT IN ('ooo') AND s.sent_at > r.received_at`, [id]));
  assert.equal(after, 0);
  // inboxes return to the pool when the campaign completes
  assert.equal(Number(await ctx.db.value('SELECT count(*) FROM inboxes WHERE campaign_id = $1', [id])), 0);
});

test('E04 LinkedIn touches are queued for every first email, respect the daily cap and go out 3 hours later', async () => {
  const t = await ctx.db.query(`SELECT t.status, t.due_at, t.sent_at, s.sent_at first_sent FROM linkedin_touches t JOIN sends s ON s.lead_id = t.lead_id AND s.step = 1 WHERE t.campaign_id = $1`, [id]);
  assert.equal(t.length, Number(await ctx.db.value('SELECT count(*) FROM sends WHERE campaign_id = $1 AND step = 1', [id])));
  for (const x of t) assert.equal(new Date(x.due_at) - new Date(x.first_sent), 3 * 3600000);
  const perDay = await ctx.db.query(`SELECT date_trunc('day', sent_at) d, count(*)::int n FROM linkedin_touches WHERE campaign_id = $1 AND status = 'sent' GROUP BY 1`, [id]);
  for (const d of perDay) assert.ok(d.n <= 20);
});

test('E05 dashboard metrics agree with the raw tables', async () => {
  const m = (await call('GET', `/campaigns/${id}/metrics`, { token: tok.owner })).body;
  assert.equal(m.emails.sent, Number(await ctx.db.value('SELECT count(*) FROM sends WHERE campaign_id = $1', [id])));
  assert.equal(m.replies.replies, Number(await ctx.db.value('SELECT count(*) FROM reply_events WHERE campaign_id = $1', [id])));
  assert.equal(m.daily.reduce((a, d) => a + d.sent, 0), m.emails.sent);
  assert.ok(m.emails.bounceRate < 0.05);
});
