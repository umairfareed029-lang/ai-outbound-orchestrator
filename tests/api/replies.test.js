'use strict';
const { setupEnv, startApp, client, bootstrap, addInboxes, campaignInReview, startSending } = require('../helpers');
const dataDir = setupEnv('api-replies');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let ctx; let call; let tok; let token; const s = {};
test.before(async () => {
  ctx = await startApp(); call = client(ctx.base); tok = await bootstrap(call);
  token = require('../../server/config').getSecrets().webhookToken;
  await addInboxes(call, tok.admin, 3, 30);
  s.id = await campaignInReview(ctx, call, tok.owner, { body: { max_leads: 25 } });
  await startSending(ctx, call, tok.owner, s.id);
  s.camp = await ctx.db.one('SELECT * FROM campaigns WHERE campaign_id = $1', [s.id]);
  s.leads = await ctx.db.query(`SELECT * FROM leads WHERE campaign_id = $1 AND status = 'uploaded' ORDER BY added_at`, [s.id]);
});
test.after(async () => { await ctx.close(); });

const hook = (body, tk = token) => call('POST', '/webhooks/instantly', { body, headers: { 'X-AIOBO-Token': tk } });
const reply = (lead, text, extra = {}) => ({ event_type: 'reply_received', timestamp: new Date().toISOString(), campaign_id: s.camp.external_campaign_id, lead_email: lead.email, email_account: 'sender@seller.example', email_id: `em-${lead.lead_id}`, reply_subject: 'Re: hello', reply_text: text, ...extra });

test('R01 the webhook endpoint rejects requests without the shared token and malformed events', async () => {
  assert.equal((await hook(reply(s.leads[0], 'hi'), 'wrong')).status, 401);
  assert.equal((await call('POST', '/webhooks/instantly', { body: { event_type: 'reply_received' } })).status, 401);
  assert.equal((await hook({ hello: 'world' })).status, 400);
});

test('R02 an email_sent event records the send, advances the lead and queues the LinkedIn touch 3 hours later', async () => {
  const lead = s.leads[0];
  const at = '2026-12-17T10:00:00.000Z';
  const r = await hook({ event_type: 'email_sent', timestamp: at, campaign_id: s.camp.external_campaign_id, lead_email: lead.email, step: 1, email_id: 'sent-1', email_subject: 'Hello' });
  assert.equal(r.status, 202);
  assert.equal(r.body.results[0].outcome, 'send step 1');
  const l = await ctx.db.one('SELECT status, current_step FROM leads WHERE lead_id = $1', [lead.lead_id]);
  assert.deepEqual([l.status, l.current_step], ['sent', 1]);
  const t = await ctx.db.one('SELECT due_at FROM linkedin_touches WHERE lead_id = $1', [lead.lead_id]);
  assert.equal(new Date(t.due_at).toISOString(), '2026-12-17T13:00:00.000Z');
});

test('R03 duplicate webhook deliveries are stored once and change nothing the second time', async () => {
  const ev = reply(s.leads[1], 'Thanks, but we are not interested at the moment.', { timestamp: '2026-12-17T11:00:00.000Z' });
  const a = await hook(ev); const b = await hook(ev);
  assert.equal(a.body.results[0].outcome, 'reply not_interested');
  assert.equal(b.body.results[0].duplicate, true);
  assert.equal(Number(await ctx.db.value('SELECT count(*) FROM reply_events WHERE lead_id = $1', [s.leads[1].lead_id])), 1);
});

test('R04 events for unknown campaigns or leads are kept for audit but not applied', async () => {
  const r = await hook({ ...reply(s.leads[2], 'hi'), campaign_id: 'no-such-campaign' });
  assert.equal(r.body.results[0].outcome, 'unknown campaign');
  const r2 = await hook({ ...reply(s.leads[2], 'hi'), lead_email: 'stranger@x.example' });
  assert.equal(r2.body.results[0].outcome, 'unknown lead');
});

test('R05 an interested reply is classified, waits for review with a suggested reply and alerts the owner by email', async () => {
  const lead = s.leads[3];
  const r = await hook(reply(lead, 'Interested. Can you share pricing and how long setup usually takes?'));
  assert.equal(r.body.results[0].outcome, 'reply interested');
  const rep = await ctx.db.one('SELECT * FROM reply_events WHERE lead_id = $1', [lead.lead_id]);
  assert.equal(rep.review_status, 'pending');
  assert.ok(rep.confidence >= 0.7);
  assert.match(rep.suggested_reply, /at 11:00 or .* at 15:00/);
  assert.equal(rep.alerted, true);
  const notes = (await call('GET', '/notifications', { token: tok.owner })).body.notifications;
  const n = notes.find((x) => x.kind === 'interested_reply');
  assert.ok(n);
  assert.equal(n.delivered.email, 'outbox');
  assert.ok(fs.readdirSync(path.join(dataDir, 'outbox')).some((f) => f.includes('interested-reply')));
  assert.equal((await ctx.db.one('SELECT status, reply_label FROM leads WHERE lead_id = $1', [lead.lead_id])).reply_label, 'interested');
  s.replyId = rep.reply_id;
});

test('R06 Approve & Send needs a label and a message, sends once, and is recorded in the audit trail', async () => {
  assert.equal((await call('POST', `/replies/${s.replyId}/approve`, { token: tok.owner, body: { label: 'interested', reply_text: 'short' } })).status, 400);
  assert.equal((await call('POST', `/replies/${s.replyId}/approve`, { token: tok.owner, body: { label: 'bogus', reply_text: 'A long enough reply text.' } })).status, 400);
  assert.equal((await call('POST', `/replies/${s.replyId}/approve`, { token: tok.owner2, body: { label: 'interested', reply_text: 'A long enough reply text.' } })).status, 403);
  const ok = await call('POST', `/replies/${s.replyId}/approve`, { token: tok.owner, body: { label: 'interested', reply_text: 'Thanks! Does Tuesday at 11:00 work for a short call?' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.reply.review_status, 'approved');
  assert.equal((await call('POST', `/replies/${s.replyId}/approve`, { token: tok.owner, body: { label: 'interested', reply_text: 'Second attempt to send.' } })).status, 409);
  const audit = (await call('GET', `/replies/${s.replyId}`, { token: tok.owner })).body.audit.map((a) => a.action);
  assert.deepEqual(audit, ['reply_classification', 'reply_sent']);
  assert.match(fs.readFileSync(path.join(dataDir, 'outbox', 'prospect-replies.log'), 'utf8'), /Does Tuesday at 11:00 work/);
});

test('R07 an unsubscribe reply suppresses the address everywhere and blocks any further message', async () => {
  const lead = s.leads[4];
  await hook(reply(lead, 'Please remove me from your mailing list.'));
  const l = await ctx.db.one('SELECT status FROM leads WHERE lead_id = $1', [lead.lead_id]);
  assert.equal(l.status, 'unsubscribed');
  const sup = (await call('GET', '/compliance/suppression', { token: tok.admin })).body.entries;
  assert.ok(sup.some((e) => e.email === lead.email && e.reason === 'unsubscribe'));
  const rep = await ctx.db.one('SELECT reply_id FROM reply_events WHERE lead_id = $1', [lead.lead_id]);
  const send = await call('POST', `/replies/${rep.reply_id}/approve`, { token: tok.owner, body: { label: 'not_interested', reply_text: 'Sorry to bother you again.' } });
  assert.equal(send.status, 409);
});

test('R08 out-of-office replies do not stop the sequence; unclear replies wait for review with label unknown', async () => {
  const ooo = s.leads[5];
  await hook(reply(ooo, 'Automatic reply: I am on annual leave and will reply when I am back next week.'));
  const l = await ctx.db.one('SELECT status, reply_label, next_due_at FROM leads WHERE lead_id = $1', [ooo.lead_id]);
  assert.equal(l.reply_label, 'ooo');
  assert.notEqual(l.status, 'replied');
  const unk = s.leads[6];
  await hook(reply(unk, 'zzz qqq'));
  const r = await ctx.db.one('SELECT label, review_status FROM reply_events WHERE lead_id = $1', [unk.lead_id]);
  assert.deepEqual([r.label, r.review_status], ['unknown', 'pending']);
});

test('R09 label override and Mark Not Interested close the review', async () => {
  const lead = s.leads[7];
  await hook(reply(lead, 'Not right now. Can you reach out again next quarter?'));
  const rep = await ctx.db.one('SELECT reply_id, label FROM reply_events WHERE lead_id = $1', [lead.lead_id]);
  assert.equal(rep.label, 'follow_up_required');
  const o = await call('POST', `/replies/${rep.reply_id}/label`, { token: tok.owner, body: { label: 'interested' } });
  assert.equal(o.body.reply.final_label, 'interested');
  const n = await call('POST', `/replies/${rep.reply_id}/not-interested`, { token: tok.owner });
  assert.equal(n.body.reply.review_status, 'closed');
  assert.equal(n.body.reply.final_label, 'not_interested');
  const list = (await call('GET', `/replies?campaign_id=${s.id}&review_status=pending`, { token: tok.owner })).body;
  assert.ok(list.replies.every((x) => x.review_status === 'pending'));
});

test('R10 a hard bounce marks the send and the lead and adds the address to the suppression list', async () => {
  const lead = s.leads[8];
  await hook({ event_type: 'email_sent', timestamp: '2026-12-17T10:05:00.000Z', campaign_id: s.camp.external_campaign_id, lead_email: lead.email, step: 1, email_id: 'sent-b' });
  await hook({ event_type: 'email_bounced', timestamp: '2026-12-17T10:06:00.000Z', campaign_id: s.camp.external_campaign_id, lead_email: lead.email, email_id: 'sent-b', bounce_type: 'hard' });
  assert.equal((await ctx.db.one('SELECT status FROM leads WHERE lead_id = $1', [lead.lead_id])).status, 'bounced');
  assert.equal((await ctx.db.one(`SELECT bounced FROM sends WHERE external_email_id = 'sent-b'`)).bounced, true);
  assert.ok(await require('../../server/services/compliance').isSuppressed(lead.email));
});
