'use strict';
const { setupEnv, startApp, client, bootstrap, campaignBody, addInboxes, campaignInReview } = require('../helpers');
setupEnv('api-campaigns');
const test = require('node:test');
const assert = require('node:assert/strict');

let ctx; let call; let tok; const s = {};
test.before(async () => { ctx = await startApp(); call = client(ctx.base); tok = await bootstrap(call); });
test.after(async () => { await ctx.close(); });

test('C01 campaign setup validation follows the SDD input constraints', async () => {
  const bad = async (patch, re) => {
    const r = await call('POST', '/campaigns', { token: tok.owner, body: { ...campaignBody(ctx.base), ...patch } });
    assert.equal(r.status, 400, JSON.stringify(patch));
    assert.match(r.body.error.message, re);
  };
  await bad({ website_input: 'not a website' }, /valid web address/);
  await bad({ max_leads: 0 }, /between 1 and 10000/);
  await bad({ max_leads: 10001 }, /between 1 and 10000/);
  await bad({ max_leads: 12.5 }, /whole number/);
  await bad({ region: 'Mars' }, /Target region/);
  await bad({ lead_source: 'linkedin' }, /Lead source/);
  await bad({ cadence: '3' }, /2 to 4/);
  await bad({ schedule: { timezone: 'Europe/London', days: [] } }, /sending day/);
});

test('C02 analyse website: scrape + ICP inference fill the ICP, record two jobs and audit entries, and track user edits', async () => {
  const r = await call('POST', '/campaigns', { token: tok.owner, body: campaignBody(ctx.base, 'routewise', { max_leads: 30 }) });
  assert.equal(r.status, 201);
  s.id = r.body.campaign.campaign_id;
  const a = await call('POST', `/campaigns/${s.id}/analyze`, { token: tok.owner });
  assert.equal(a.status, 200);
  const icp = a.body.campaign.icp_definition;
  assert.equal(icp.category, 'logistics_software');
  assert.ok(icp.buyer_roles.includes('Fleet Manager'));
  assert.equal(a.body.lowConfidence, false);
  const jobs = (await call('GET', `/campaigns/${s.id}/jobs`, { token: tok.owner })).body.jobs;
  assert.deepEqual(jobs.map((j) => [j.stage, j.status]), [['scrape', 'done'], ['icp', 'done']]);
  const audit = (await call('GET', `/campaigns/${s.id}/audit`, { token: tok.owner })).body;
  assert.ok(audit.actions.includes('icp_inference') && audit.actions.includes('website_scrape'));
  // saving the inferred ICP unchanged keeps its source; a real edit marks it as edited (DEF-12)
  assert.equal(a.body.campaign.icp_source, 'builtin');
  const same = await call('PATCH', `/campaigns/${s.id}`, { token: tok.owner, body: { icp_definition: icp } });
  assert.equal(same.body.campaign.icp_source, 'builtin');
  const edited = await call('PATCH', `/campaigns/${s.id}`, { token: tok.owner, body: { icp_definition: { ...icp, buyer_roles: ['Fleet Manager', 'Operations Director'] } } });
  assert.equal(edited.body.campaign.icp_source, 'builtin+edited');
});

test('C03 a JavaScript-only website gives low confidence and suggested ICP templates (error case A)', async () => {
  const r = await call('POST', '/campaigns', { token: tok.owner, body: campaignBody(ctx.base, 'nimbus-app') });
  const a = await call('POST', `/campaigns/${r.body.campaign.campaign_id}/analyze`, { token: tok.owner });
  assert.equal(a.status, 200);
  assert.equal(a.body.lowConfidence, true);
  assert.ok(a.body.templates.length >= 10);
  const missing = await call('POST', '/campaigns', { token: tok.owner, body: campaignBody(ctx.base, 'does-not-exist') });
  const b = await call('POST', `/campaigns/${missing.body.campaign.campaign_id}/analyze`, { token: tok.owner });
  assert.equal(b.status, 422);
  assert.ok(b.body.error.details.templates.length >= 10);
});

test('C04 the ICP can be edited before launch; a campaign without buyer roles cannot launch', async () => {
  const r = await call('POST', '/campaigns', { token: tok.owner, body: campaignBody(ctx.base) });
  const id = r.body.campaign.campaign_id;
  assert.equal((await call('POST', `/campaigns/${id}/launch`, { token: tok.owner })).status, 400);
  const noRoles = await call('PATCH', `/campaigns/${id}`, { token: tok.owner, body: { icp_definition: { product: 'x', industry: 'Retail', buyer_roles: [], pain_points: ['a'] } } });
  assert.equal(noRoles.status, 400);
  const ok = await call('PATCH', `/campaigns/${id}`, { token: tok.owner, body: { icp_definition: { product: 'x', industry: 'Retail', buyer_roles: ['Store Manager'], pain_points: ['a', 'b', 'c'], company_size_buckets: ['11-50'] } } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.campaign.icp_source, 'manual');
});

test('C05 owners cannot see or change another owner\'s campaign; administrators can see it', async () => {
  assert.equal((await call('GET', `/campaigns/${s.id}`, { token: tok.owner2 })).status, 403);
  assert.equal((await call('POST', `/campaigns/${s.id}/launch`, { token: tok.owner2 })).status, 403);
  assert.equal((await call('GET', `/campaigns/${s.id}`, { token: tok.admin })).status, 200);
  const list2 = (await call('GET', '/campaigns', { token: tok.owner2 })).body.campaigns;
  assert.equal(list2.length, 0);
});

test('C06 launch runs fetch -> verify -> copy and, with automatic start off, stops for human review; only valid addresses get copy', async () => {
  const l = await call('POST', `/campaigns/${s.id}/launch`, { token: tok.owner });
  assert.equal(l.status, 200);
  assert.equal(l.body.campaign.status, 'running');
  assert.equal((await call('POST', `/campaigns/${s.id}/launch`, { token: tok.owner })).status, 409);
  await ctx.jobs.drain({ until: async () => (await ctx.db.one('SELECT stage FROM campaigns WHERE campaign_id = $1', [s.id])).stage === 'review' });
  const m = (await call('GET', `/campaigns/${s.id}/metrics`, { token: tok.owner })).body;
  assert.equal(m.leads.total, 30);
  assert.equal(m.sequences.total, m.leads.valid);
  assert.equal(m.sequences.approved, 0);
  assert.equal(m.emails.sent, 0);
  const statuses = (await call('GET', `/campaigns/${s.id}/jobs`, { token: tok.owner })).body.jobs.map((j) => `${j.stage}:${j.status}`);
  assert.deepEqual(statuses, ['scrape:done', 'icp:done', 'fetch:done', 'verify:done', 'copy:done']);
});

test('C07 leads list filters, pagination and the CSV export', async () => {
  const all = (await call('GET', `/campaigns/${s.id}/leads?page_size=10`, { token: tok.owner })).body;
  assert.equal(all.total, 30); assert.equal(all.leads.length, 10);
  const p3 = (await call('GET', `/campaigns/${s.id}/leads?page_size=10&page=3`, { token: tok.owner })).body;
  assert.equal(p3.leads.length, 10);
  assert.ok(!all.leads.some((x) => p3.leads.find((y) => y.lead_id === x.lead_id)));
  const valid = (await call('GET', `/campaigns/${s.id}/leads?verification=valid`, { token: tok.owner })).body;
  assert.ok(valid.leads.every((x) => x.verification_status === 'valid'));
  const name = all.leads[0].last_name;
  const q = (await call('GET', `/campaigns/${s.id}/leads?q=${encodeURIComponent(name)}`, { token: tok.owner })).body;
  assert.ok(q.leads.length >= 1 && q.leads.every((x) => `${x.first_name} ${x.last_name} ${x.company_name} ${x.email} ${x.title}`.toLowerCase().includes(name.toLowerCase())));
  const csv = await call('GET', `/campaigns/${s.id}/leads/export.csv`, { token: tok.owner });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.equal(csv.text.trim().split('\r\n').length, 31);
});

test('C08 editing copy re-runs the guardrail and warns about unsupported claims', async () => {
  const seqs = (await call('GET', `/campaigns/${s.id}/sequences`, { token: tok.owner })).body.sequences;
  const seq = seqs[0];
  const r = await call('PATCH', `/sequences/${seq.sequence_id}`, { token: tok.owner, body: { first_line: 'Congrats on your recent funding round and award!', body: `${seq.body}\nWe are the market leader.` } });
  assert.equal(r.status, 200);
  assert.equal(r.body.sequence.grounded, false);
  assert.equal(r.body.sequence.approved, false);
  assert.ok(r.body.warnings.some((w) => /not grounded/.test(w)));
  assert.ok(r.body.warnings.some((w) => /unsupported claims/.test(w)));
  const back = await call('PATCH', `/sequences/${seq.sequence_id}`, { token: tok.owner, body: { first_line: seq.first_line, body: seq.body, approved: true } });
  assert.equal(back.body.sequence.grounded, true);
  assert.equal(back.body.sequence.approved, true);
});

test('C09 sending cannot start without approvals or without free inboxes', async () => {
  const id2 = await campaignInReview(ctx, call, tok.owner, { site: 'hireloop', body: { max_leads: 12 } });
  assert.equal((await call('POST', `/campaigns/${id2}/start-sending`, { token: tok.owner })).status, 400);
  await call('POST', `/campaigns/${id2}/sequences/approve`, { token: tok.owner, body: { all_grounded: true } });
  assert.equal((await call('POST', `/campaigns/${id2}/start-sending`, { token: tok.owner })).status, 409);
  s.id2 = id2;
});

test('C10 start sending allocates inboxes, uploads approved leads and moves to the sending stage', async () => {
  await addInboxes(call, tok.admin, 3, 30);
  await call('POST', `/campaigns/${s.id}/sequences/approve`, { token: tok.owner, body: { all_grounded: true } });
  const plan = (await call('GET', `/campaigns/${s.id}/allocation`, { token: tok.owner })).body.plan;
  assert.ok(plan.withBuffer >= 1 && plan.chosen.length === plan.withBuffer);
  const r = await call('POST', `/campaigns/${s.id}/start-sending`, { token: tok.owner });
  assert.equal(r.status, 200);
  await ctx.jobs.drain({ until: async () => (await ctx.db.one('SELECT stage FROM campaigns WHERE campaign_id = $1', [s.id])).stage === 'sending' });
  const m = (await call('GET', `/campaigns/${s.id}/metrics`, { token: tok.owner })).body;
  assert.equal(m.leads.uploaded, m.sequences.approved);
  const allocated = await ctx.db.query('SELECT * FROM inboxes WHERE campaign_id = $1', [s.id]);
  assert.equal(allocated.length, plan.withBuffer);
  assert.equal((await call('PATCH', `/campaigns/${s.id}`, { token: tok.owner, body: { schedule: campaignBody(ctx.base).schedule } })).status, 409);
});

test('C11 pause and resume; a sending campaign cannot be deleted until paused', async () => {
  assert.equal((await call('DELETE', `/campaigns/${s.id}`, { token: tok.owner })).status, 409);
  const p = await call('POST', `/campaigns/${s.id}/pause`, { token: tok.owner, body: { reason: 'Testing pause' } });
  assert.equal(p.body.campaign.status, 'paused');
  const adv = await call('POST', '/sandbox/advance-day', { token: tok.owner, body: { days: 1 } });
  assert.equal(adv.status, 200);
  assert.equal(Number(await ctx.db.value('SELECT count(*) FROM sends WHERE campaign_id = $1', [s.id])), 0);
  const r = await call('POST', `/campaigns/${s.id}/resume`, { token: tok.owner });
  assert.equal(r.body.campaign.status, 'running');
  await call('POST', '/sandbox/advance-day', { token: tok.owner, body: { days: 1 } });
  assert.ok(Number(await ctx.db.value('SELECT count(*) FROM sends WHERE campaign_id = $1', [s.id])) > 0);
});

test('C12 CSV import before launch adds valid rows, skips suppressed addresses, and is refused after launch', async () => {
  const r = await call('POST', '/campaigns', { token: tok.owner, body: campaignBody(ctx.base, 'brightdesk', { max_leads: 10 }) });
  const id = r.body.campaign.campaign_id;
  await call('POST', '/compliance/suppression', { token: tok.admin, body: { email: 'blocked@acme.example' } });
  const fd = new FormData();
  fd.append('file', new Blob(['first_name,last_name,email,company_name\nAna,Lopez,ana@acme.example,Acme\nBad,Row,not-an-email,Acme\nBlock,Ed,blocked@acme.example,Acme\n'], { type: 'text/csv' }), 'leads.csv');
  const imp = await call('POST', `/campaigns/${id}/leads/import`, { token: tok.owner, form: fd });
  assert.equal(imp.status, 200);
  assert.equal(imp.body.inserted, 1);
  assert.equal(imp.body.skippedSuppressed, 1);
  assert.equal(imp.body.errorCount, 1);
  const fd2 = new FormData();
  fd2.append('file', new Blob(['first_name,email\nX,x@y.example\n'], { type: 'text/csv' }), 'l.csv');
  assert.equal((await call('POST', `/campaigns/${s.id}/leads/import`, { token: tok.owner, form: fd2 })).status, 409);
});

// Waits until a campaign reaches one of `stages`; a small sandbox list can (correctly) trip the 30% risky-address
// rule, and the operator then reviews and resumes, as in campaignInReview.
async function waitFor(id, stages) {
  const st = () => ctx.db.one('SELECT stage, status, paused_reason FROM campaigns WHERE campaign_id = $1', [id]);
  const until = async () => { const x = await st(); return stages.includes(x.stage) || x.status === 'paused'; };
  await ctx.jobs.drain({ until });
  if ((await st()).status === 'paused' && /risky/.test((await st()).paused_reason)) {
    await call('POST', `/campaigns/${id}/resume`, { token: tok.owner });
    await ctx.jobs.drain({ until });
  }
  return st();
}

test('C13 automatic start: after the copy is written, grounded sequences are approved and sending starts without a click', async () => {
  await addInboxes(call, tok.admin, 3, 30);
  const c = (await call('POST', '/campaigns', { token: tok.owner, body: campaignBody(ctx.base, 'brightdesk', { max_leads: 12, auto_start: true }) })).body.campaign;
  assert.equal(c.auto_start, true);
  await call('POST', `/campaigns/${c.campaign_id}/analyze`, { token: tok.owner });
  await call('POST', `/campaigns/${c.campaign_id}/launch`, { token: tok.owner });
  const st = await waitFor(c.campaign_id, ['sending']);
  assert.deepEqual([st.stage, st.status], ['sending', 'running']);
  const seq = await ctx.db.one(
    `SELECT count(*) FILTER (WHERE s.approved)::int approved, count(*) FILTER (WHERE s.grounded)::int grounded,
            count(*) FILTER (WHERE s.approved AND NOT s.grounded)::int ungrounded_approved, count(*) FILTER (WHERE s.approved_by IS NOT NULL)::int by_person
     FROM email_sequences s JOIN leads l USING (lead_id) WHERE l.campaign_id = $1`, [c.campaign_id]);
  assert.ok(seq.approved > 0);
  assert.deepEqual([seq.approved, seq.ungrounded_approved, seq.by_person], [seq.grounded, 0, 0]);
  const actions = (await ctx.db.query('SELECT action FROM audit_logs WHERE campaign_id = $1', [c.campaign_id])).map((a) => a.action);
  assert.ok(actions.includes('copy_auto_approved') && actions.includes('auto_start') && !actions.includes('start_sending'));
  const kinds = (await ctx.db.query('SELECT kind FROM notifications WHERE campaign_id = $1', [c.campaign_id])).map((n) => n.kind);
  assert.ok(kinds.includes('sending_started') && !kinds.includes('review_ready'));
  assert.equal(Number(await ctx.db.value('SELECT count(*) FROM leads WHERE campaign_id = $1 AND external_lead_id IS NOT NULL', [c.campaign_id])), seq.approved);
});

test('C14 automatic start waits in review when no inbox is free; the switch can change only until the copy is written', async () => {
  const c = (await call('POST', '/campaigns', { token: tok.owner, body: campaignBody(ctx.base, 'brightdesk', { max_leads: 12, auto_start: true }) })).body.campaign;
  const id = c.campaign_id;
  assert.equal((await call('PATCH', `/campaigns/${id}`, { token: tok.owner, body: { auto_start: false } })).body.campaign.auto_start, false);
  assert.equal((await call('PATCH', `/campaigns/${id}`, { token: tok.owner, body: { auto_start: true } })).body.campaign.auto_start, true);
  await call('POST', `/campaigns/${id}/analyze`, { token: tok.owner });
  await call('POST', `/campaigns/${id}/launch`, { token: tok.owner });
  // while leads are being found the switch can still change, but other settings cannot
  assert.equal((await call('PATCH', `/campaigns/${id}`, { token: tok.owner, body: { max_leads: 5 } })).status, 409);
  assert.equal((await call('PATCH', `/campaigns/${id}`, { token: tok.owner, body: { auto_start: true } })).status, 200);
  const paused = (await ctx.db.query(`UPDATE inboxes SET state = 'paused' WHERE campaign_id IS NULL AND state = 'active' RETURNING inbox_id`)).map((r) => r.inbox_id);
  const st = await waitFor(id, ['review', 'sending']);
  assert.deepEqual([st.stage, st.status], ['review', 'running']);
  const approved = Number(await ctx.db.value('SELECT count(*) FROM email_sequences s JOIN leads l USING (lead_id) WHERE l.campaign_id = $1 AND s.approved', [id]));
  assert.ok(approved > 0);
  const held = await ctx.db.one(`SELECT body FROM notifications WHERE campaign_id = $1 AND kind = 'auto_start_held'`, [id]);
  assert.match(held.body, /No free sending inboxes/);
  assert.equal((await call('PATCH', `/campaigns/${id}`, { token: tok.owner, body: { auto_start: false } })).status, 409);
  await addInboxes(call, tok.admin, 2, 30);
  const r = await call('POST', `/campaigns/${id}/start-sending`, { token: tok.owner });
  assert.equal(r.status, 200, r.text);
  assert.equal((await waitFor(id, ['sending'])).stage, 'sending');
  if (paused.length) await ctx.db.query(`UPDATE inboxes SET state = 'active' WHERE inbox_id = ANY($1::uuid[])`, [paused]);
});
