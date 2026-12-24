'use strict';
// Live-mode contract test. Every provider is switched to "live" and pointed at a local mock server
// that follows the request/response formats in the providers' public documentation (checked
// December 2026). The test proves the connectors send correctly shaped, authenticated requests and
// handle the documented responses. It does NOT prove behaviour against the real services.
const { setupEnv, startApp, client, bootstrap, campaignBody } = require('../helpers');
setupEnv('e2e-live');
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { once } = require('events');

const log = [];
let mock; let mockBase;
const W = (n) => Array.from({ length: n }, (_, i) => ['clear', 'simple', 'support', 'teams', 'faster', 'replies', 'every', 'week'][i % 8]).join(' ');

function llmAnswer(system, user) {
  if (/ICP \(ideal customer profile\) detection/.test(system)) {
    return { product: 'Help desk software for support teams', industry: 'E-commerce, SaaS', target_industries: ['E-commerce', 'SaaS'], company_size_bucket: '11-50', company_size_buckets: ['11-50', '51-200'], target_geographies: ['United Kingdom'], buyer_roles: ['Head of Customer Support', 'Support Manager'], seniorities: ['head', 'manager'], pain_points: ['Backlog grows', 'Slow first replies', 'Too many inboxes'], messaging_angle: 'Answer customers faster.', confidence: 0.9 };
  }
  if (/top B2B copywriter/.test(system)) {
    const first = (user.match(/Name: (\S+)/) || [])[1];
    const snippet = ((user.match(/PROSPECT SOURCE[^\n]*\n- (.+?) \(/) || [])[1] || '').replace(/\.$/, '');
    // names starting with A get an invented but harmless-sounding first line; names starting with C get an invented funding claim
    let firstLine = `I saw that ${snippet}.`;
    if (/^A/.test(first)) firstLine = 'Loved your talk at the Leeds retail summit last week.';
    if (/^C/.test(first)) firstLine = 'Congrats on closing your Series B funding round last month.';
    const body = `Hi ${first},\n\n${firstLine}\n\n${W(110 - firstLine.split(' ').length)}\n\nWould a 15-minute call next week help?\n\nBest,\nUmair`;
    const followups = (user.match(/exactly (\d) short follow-up/) || system.match(/exactly (\d) short follow-up/) || [0, 2])[1];
    return { subject: 'Faster replies for your team', first_line: firstLine, body, cta_text: 'A 15-minute call', followups: Array.from({ length: Number(followups) }, (_, i) => `Hi ${first}, quick follow-up number ${i + 1} on my note about faster support replies. Would a short call next week be useful for your team?`) };
  }
  if (/You classify replies/.test(system)) {
    if (/pricing|call/i.test(user)) return { label: 'interested', confidence: 0.93, unsubscribe: false, complaint: false, reason: 'Asks for pricing.' };
    return { label: 'not_interested', confidence: 0.8, unsubscribe: /remove/i.test(user), complaint: false, reason: 'Declines.' };
  }
  if (/natural replies/.test(system)) return { reply: 'Thanks for the reply! Would Tuesday at 11:00 or Wednesday at 15:00 work for a quick call?' };
  return { ok: true };
}

// Claude research mock: a search, a fetched company page, then the model's JSON. The first research request is
// paused (stop_reason "pause_turn") so the connector must send the assistant turn back to continue it.
const SHOPS = [0, 1, 2, 3, 4, 5, 6].map((i) => ({ i, domain: `shop${i}.example`, fact: `Shop ${i} opened a new showroom in Leeds in March and now ships to 12 countries.` }));
const pageText = (sh) => `Shop ${sh.i} sells handmade furniture online across the United Kingdom. ${sh.fact} Contact us any time.`;
const person = (first, last, shop, extra = {}) => ({
  first_name: first, last_name: last, title: 'Head of Customer Support', company_name: `Shop ${shop}`, company_domain: `shop${shop}.example`,
  city: 'Leeds', country: 'United Kingdom', industry: 'E-commerce', employees: 40, person_source_url: `https://shop${shop}.example/team`,
  person_linkedin: `https://linkedin.example/in/${first.toLowerCase()}-${last.toLowerCase()}`, email_pattern: 'first.last', pattern_source_url: `https://shop${shop}.example/contact`,
  facts: [{ text: SHOPS[shop].fact, source_url: `https://shop${shop}.example/about` }], ...extra,
});
const RESEARCH_LEADS = [
  person('Alice', 'Archer', 0),
  person('Ben', 'Brook', 0, { email: 'ben@shop0.example', email_source_url: 'https://shop0.example/team', email_pattern: 'unknown' }),
  person('Jon', 'Jones', 0), // a third person at the same company is not kept
  person('Cara', 'Cole', 1),
  person('Dora', 'Dunn', 2, { pattern_source_url: '' }), // no evidence for the pattern: guessed, so risky
  person('Eve', 'Evans', 3, { email_pattern: 'f.last' }),
  person('Fay', 'Ford', 4), // shop4.example has no mail server: invalid
  person('Gus', 'Gray', 5, { email_pattern: 'first' }),
  person('Hal', 'Hart', 5, { email_pattern: 'first' }),
  person('Kim', 'Kerr', 6, { facts: [{ text: 'Shop 6 raised a Series B round of 20 million last month.', source_url: 'https://shop6.example/about' }, { text: SHOPS[6].fact, source_url: 'https://shop6.example/about' }] }),
  person('Ivy', 'Inman', 6, { person_source_url: 'https://shop6.example/people/ivy' }), // page never retrieved: dropped
];
let researchCalls = 0;
function researchAnswer(body) {
  researchCalls += 1;
  const search = [{ type: 'server_tool_use', id: `s${researchCalls}`, name: 'web_search', input: { query: 'furniture e-commerce Leeds head of customer support' } },
    { type: 'web_search_tool_result', tool_use_id: `s${researchCalls}`, content: [...SHOPS.flatMap((sh) => [`https://${sh.domain}/team`, `https://${sh.domain}/contact`]), ...RESEARCH_LEADS.map((l) => l.person_linkedin)].map((url) => ({ type: 'web_search_result', url, title: url, encrypted_content: 'x', page_age: 'December 2026' })) }];
  if (body.messages.length === 1 && researchCalls === 1) return { stop_reason: 'pause_turn', content: search };
  const fetches = SHOPS.flatMap((sh) => [{ type: 'server_tool_use', id: `f${sh.i}`, name: 'web_fetch', input: { url: `https://${sh.domain}/about` } },
    { type: 'web_fetch_tool_result', tool_use_id: `f${sh.i}`, content: { type: 'web_fetch_result', url: `https://${sh.domain}/about`, content: { type: 'document', source: { type: 'text', media_type: 'text/plain', data: pageText(sh) } }, retrieved_at: '2026-12-18T10:00:00Z' } }]);
  return { stop_reason: 'end_turn', content: [...(body.messages.length === 1 ? search : []), ...fetches, { type: 'text', text: JSON.stringify({ leads: RESEARCH_LEADS }) }] };
}

// DNS for the live email check: every shop has an MX record except shop4.example, which has no mail server at all.
const dns = require('dns');
dns.promises.Resolver.prototype.resolveMx = async function resolveMx(domain) {
  if (domain === 'shop4.example') throw Object.assign(new Error('no data'), { code: 'ENODATA' });
  return [{ exchange: `mx.${domain}`, priority: 10 }];
};
dns.promises.Resolver.prototype.resolve4 = async function resolve4() { throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' }); };

async function startMock() {
  mock = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const url = new URL(req.url, 'http://x');
    const body = raw ? JSON.parse(raw) : null;
    log.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, body });
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    const p = url.pathname;
    if (p.startsWith('/research/')) {
      if (req.headers['x-api-key'] !== 'research-key' || req.headers['anthropic-version'] !== '2023-06-01') return send(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
      if (p === '/research/models' && req.method === 'GET') return send(200, { data: [{ id: 'claude-sonnet-5-5', type: 'model' }], has_more: false });
      if (p === '/research/messages') {
        const a = researchAnswer(body);
        return send(200, { id: `msg_${researchCalls}`, type: 'message', role: 'assistant', model: body.model, stop_reason: a.stop_reason, content: a.content, usage: { input_tokens: 5000, output_tokens: 900, server_tool_use: { web_search_requests: 1, web_fetch_requests: a.stop_reason === 'pause_turn' ? 0 : 7 } } });
      }
    }
    if (p.startsWith('/instantly/')) {
      if (req.headers.authorization !== 'Bearer inst-key') return send(401, { message: 'Missing Authorization header' });
      if (p === '/instantly/campaigns' && req.method === 'GET') return send(200, { items: [] });
      if (p === '/instantly/campaigns') return send(200, { id: 'inst-cmp-1', name: body.name });
      if (p === '/instantly/leads/add') return send(200, { status: 'success', leads_uploaded: body.leads.length, created_leads: body.leads.map((l, index) => ({ id: `inst-lead-${index}`, email: l.email, index })) });
      if (/\/instantly\/campaigns\/inst-cmp-1\/(activate|pause)/.test(p)) return send(200, { id: 'inst-cmp-1' });
      if (p === '/instantly/emails/reply') return send(200, { id: 'inst-email-reply-1' });
      if (p === '/instantly/webhooks') return send(200, { id: 'inst-webhook-1' });
    }
    if (p === '/linkedin-hook') { res.writeHead(200); return res.end('ok'); }
    if (p === '/llm/chat/completions') {
      if (req.headers.authorization !== 'Bearer llm-key') return send(401, { error: { message: 'bad key' } });
      const system = body.messages[0].content; const user = body.messages[1].content;
      if (process.env.LLM_MOCK_BROKEN === '1') return send(200, { model: body.model, choices: [{ message: { content: 'I cannot do that' } }] });
      return send(200, { model: body.model, choices: [{ message: { role: 'assistant', content: JSON.stringify(llmAnswer(system, user)) } }] });
    }
    if (p === '/anthropic/messages') {
      if (req.headers['x-api-key'] !== 'anth-key' || req.headers['anthropic-version'] !== '2023-06-01') return send(401, { error: { message: 'bad key' } });
      return send(200, { model: body.model, content: [{ type: 'text', text: JSON.stringify(llmAnswer(body.system, body.messages[0].content)) }] });
    }
    return send(404, { error: `no mock for ${req.method} ${p}` });
  });
  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  mockBase = `http://127.0.0.1:${mock.address().port}`;
}

let ctx; let call; let tok; let id;
const find = (pathPart, method = 'POST') => log.filter((r) => r.path.includes(pathPart) && r.method === method);

test.before(async () => {
  await startMock();
  ctx = await startApp(); call = client(ctx.base); tok = await bootstrap(call);
  const connect = async (provider, secret, config) => {
    const r = await call('POST', '/providers/connect', { token: tok.admin, body: { provider, mode: 'live', secret, config } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.test.ok, true, `${provider}: ${JSON.stringify(r.body.test)}`);
  };
  await connect('research', 'research-key', { baseUrl: `${mockBase}/research`, model: 'claude-sonnet-5-5', leadsPerBatch: 10 });
  await connect('instantly', 'inst-key', { baseUrl: `${mockBase}/instantly` });
  await connect('linkedin', `${mockBase}/linkedin-hook`, {});
  await connect('llm', 'llm-key', { kind: 'openai_compatible', baseUrl: `${mockBase}/llm`, model: 'mock-model-1' });
  await require('../../server/services/settings').set({ public_url: 'https://aiobo-tunnel.example' });
  await call('POST', '/inboxes', { token: tok.admin, body: { emails: 'live1@seller.example\nlive2@seller.example', age_days: 40 } });
});
test.after(async () => { await ctx.close(); mock.close(); });

test('L01 provider tests call the documented endpoints with the right authentication', () => {
  const models = find('/research/models', 'GET')[0];
  assert.deepEqual([models.headers['x-api-key'], models.headers['anthropic-version']], ['research-key', '2023-06-01']);
  assert.equal(find('/instantly/campaigns', 'GET')[0].headers.authorization, 'Bearer inst-key');
  assert.equal(find('/llm/chat/completions')[0].headers.authorization, 'Bearer llm-key');
});

test('L02 live analysis uses the LLM, validates its JSON and records the prompt and response', async () => {
  const c = await call('POST', '/campaigns', { token: tok.owner, body: campaignBody(ctx.base, 'brightdesk', { max_leads: 10, cadence: '3, 4' }) });
  id = c.body.campaign.campaign_id;
  const a = await call('POST', `/campaigns/${id}/analyze`, { token: tok.owner });
  assert.equal(a.status, 200);
  assert.equal(a.body.campaign.icp_source, 'llm');
  assert.deepEqual(a.body.campaign.icp_definition.buyer_roles, ['Head of Customer Support', 'Support Manager']);
  const req = find('/llm/chat/completions').pop();
  assert.equal(req.body.model, 'mock-model-1');
  assert.deepEqual(req.body.response_format, { type: 'json_object' });
  const audit = await ctx.db.one(`SELECT * FROM audit_logs WHERE campaign_id = $1 AND action = 'icp_inference'`, [id]);
  assert.equal(audit.model, 'mock-model-1');
  assert.match(audit.prompt, /BrightDesk/);
});

test('L03 live sourcing: Claude research with web search and web fetch, evidence checks, a paused turn, and free email checks with DNS', async () => {
  await call('POST', `/campaigns/${id}/launch`, { token: tok.owner });
  await ctx.jobs.drain({ timeoutMs: 30000, until: async () => (await ctx.db.one('SELECT stage FROM campaigns WHERE campaign_id = $1', [id])).stage === 'review' });
  const reqs = find('/research/messages');
  const first = reqs[0];
  assert.equal(first.body.model, 'claude-sonnet-5-5');
  assert.deepEqual(first.body.tools.map((t) => t.type), ['web_search_20250305', 'web_fetch_20250910']);
  assert.deepEqual(first.body.tools[0].user_location, { type: 'approximate', country: 'GB' });
  assert.match(first.body.system, /B2B lead researcher/);
  assert.match(first.body.messages[0].content, /Find 10 people/);
  // the paused turn is continued by sending the assistant turn back unchanged
  assert.deepEqual(reqs[1].body.messages.map((m) => m.role), ['user', 'assistant']);
  assert.equal(reqs[1].body.messages[1].content[1].type, 'web_search_tool_result');
  // 9 people had evidence, so research asked again; later batches exclude the companies already found and
  // find nobody new, so after 3 empty batches the campaign continues with the 9 leads (error case C)
  assert.match(reqs[2].body.messages[0].content, /already found\): .*shop0\.example/);
  assert.equal(reqs.length, 5);
  const leads = await ctx.db.query('SELECT first_name, email, email_confidence, verification_status, verification_result, research, search_link FROM leads WHERE campaign_id = $1 ORDER BY first_name', [id]);
  const by = Object.fromEntries(leads.map((l) => [l.first_name, l]));
  assert.deepEqual(Object.keys(by).sort(), ['Alice', 'Ben', 'Cara', 'Dora', 'Eve', 'Fay', 'Gus', 'Hal', 'Kim']);
  assert.deepEqual([by.Alice.email, by.Alice.email_confidence, by.Alice.verification_status], ['alice.archer@shop0.example', 'pattern', 'valid']);
  assert.deepEqual([by.Ben.email, by.Ben.email_confidence, by.Ben.verification_result], ['ben@shop0.example', 'published', 'ok_published']);
  assert.deepEqual([by.Dora.email_confidence, by.Dora.verification_status, by.Dora.verification_result], ['guessed', 'risky', 'pattern_guess']);
  assert.deepEqual([by.Eve.email, by.Gus.email], ['e.evans@shop3.example', 'gus@shop5.example']);
  assert.deepEqual([by.Fay.verification_status, by.Fay.verification_result], ['invalid', 'no_mail_server']);
  // Kim's invented funding sentence is not on the fetched page, so only the real fact is kept
  assert.deepEqual(by.Kim.research.map((r) => r.text), [SHOPS[6].fact]);
  assert.equal(by.Alice.search_link, 'https://shop0.example/team');
  const fetchJob = await ctx.db.one(`SELECT result FROM jobs WHERE campaign_id = $1 AND stage = 'fetch'`, [id]);
  assert.deepEqual([fetchJob.result.found, fetchJob.result.stopped], [9, 'exhausted']);
  // totals over the 4 answers: Ivy has no retrieved source page in each; Kim's invented fact once; then all 10
  // remaining people (Jon included) belong to excluded companies in each of the 3 later answers
  assert.deepEqual([fetchJob.result.dropped.unsourced_person, fetchJob.result.dropped.unsupported_fact, fetchJob.result.dropped.excluded], [4, 1, 30]);
  const audit = await ctx.db.one(`SELECT * FROM audit_logs WHERE campaign_id = $1 AND action = 'lead_research' ORDER BY created_at LIMIT 1`, [id]);
  assert.equal(audit.model, 'claude-sonnet-5-5');
  assert.match(audit.response, /9 people with evidence, 9 new/);
});

test('L04 live copywriting uses the LLM; the guardrail replaces an ungrounded first line and rejects an email with an invented funding claim', async () => {
  const seqs = await ctx.db.query('SELECT s.*, l.first_name, l.lead_id FROM email_sequences s JOIN leads l USING (lead_id) WHERE l.campaign_id = $1', [id]);
  assert.equal(seqs.length, 7); // valid addresses only: Dora is risky and Fay invalid
  const normal = seqs.filter((s) => !/^[AC]/.test(s.first_name));
  assert.ok(normal.length >= 5 && normal.every((s) => s.generator === 'llm' && s.model === 'mock-model-1' && s.grounded));
  const alice = seqs.find((s) => s.first_name === 'Alice');
  assert.equal(alice.generator, 'llm');
  assert.equal(alice.grounded, false);
  assert.match(alice.first_line, /^I came across Shop 0 /);
  assert.ok(!/retail summit/.test(alice.body));
  const cara = seqs.find((s) => s.first_name === 'Cara');
  assert.equal(cara.generator, 'builtin');
  assert.ok(!/Series B/.test(cara.body));
  const rejected = await ctx.db.one(`SELECT response FROM audit_logs WHERE entity_id = $1 AND action = 'copy_llm_rejected'`, [cara.lead_id]);
  assert.match(rejected.response, /unsupported claims in email: funding, series round/);
});

test('L05 live launch: Instantly campaign, lead upload with copy variables, webhook registration and activation', async () => {
  await call('POST', `/campaigns/${id}/sequences/approve`, { token: tok.owner, body: { all: true } });
  const r = await call('POST', `/campaigns/${id}/start-sending`, { token: tok.owner });
  assert.equal(r.status, 200, r.text);
  await ctx.jobs.drain({ timeoutMs: 30000, until: async () => (await ctx.db.one('SELECT stage FROM campaigns WHERE campaign_id = $1', [id])).stage === 'sending' });
  const created = find('/instantly/campaigns').find((x) => x.path === '/instantly/campaigns');
  assert.deepEqual(created.body.email_list.sort(), ['live1@seller.example', 'live2@seller.example']);
  assert.equal(created.body.sequences[0].steps.length, 3);
  const add = find('/instantly/leads/add')[0];
  assert.equal(add.body.campaign_id, 'inst-cmp-1');
  assert.equal(add.body.leads.length, 7);
  assert.ok(add.body.leads.every((l) => l.custom_variables.ai_subject && l.custom_variables.ai_body && l.custom_variables.ai_followup_2));
  assert.ok(add.body.leads.every((l) => !/Series B|retail summit/.test(JSON.stringify(l))));
  const hook = find('/instantly/webhooks')[0];
  assert.equal(hook.body.target_hook_url, 'https://aiobo-tunnel.example/api/v1/webhooks/instantly');
  assert.equal(hook.body.headers['X-AIOBO-Token'], require('../../server/config').getSecrets().webhookToken);
  assert.equal(find('/instantly/campaigns/inst-cmp-1/activate').length, 1);
  const c = await ctx.db.one('SELECT external_campaign_id, provider_mode FROM campaigns WHERE campaign_id = $1', [id]);
  assert.deepEqual(c, { external_campaign_id: 'inst-cmp-1', provider_mode: 'live' });
});

test('L06 Instantly webhooks drive sends and replies; the LLM classifies; Approve & Send calls the Instantly reply endpoint', async () => {
  const token = require('../../server/config').getSecrets().webhookToken;
  const lead = await ctx.db.one(`SELECT * FROM leads WHERE campaign_id = $1 AND external_lead_id IS NOT NULL ORDER BY added_at LIMIT 1`, [id]);
  const post = (b) => call('POST', '/webhooks/instantly', { body: b, headers: { 'X-AIOBO-Token': token } });
  const now = new Date();
  await post({ event_type: 'email_sent', timestamp: now.toISOString(), campaign_id: 'inst-cmp-1', lead_email: lead.email, email_account: 'live1@seller.example', step: 1, email_id: 'inst-email-1' });
  const r = await post({ event_type: 'reply_received', timestamp: new Date(now.getTime() + 3600000).toISOString(), campaign_id: 'inst-cmp-1', lead_email: lead.email, email_account: 'live1@seller.example', email_id: 'inst-email-2', reply_subject: 'Re: Faster replies', reply_text: 'Can you send pricing? Happy to take a call.' });
  assert.equal(r.body.results[0].outcome, 'reply interested');
  const rep = await ctx.db.one('SELECT * FROM reply_events WHERE lead_id = $1', [lead.lead_id]);
  assert.equal(rep.classifier, 'llm');
  assert.match(rep.suggested_reply, /Tuesday at 11:00/);
  const ok = await call('POST', `/replies/${rep.reply_id}/approve`, { token: tok.owner, body: { label: 'interested', reply_text: rep.suggested_reply } });
  assert.equal(ok.status, 200);
  const sent = find('/instantly/emails/reply')[0];
  assert.deepEqual([sent.body.eaccount, sent.body.reply_to_uuid, sent.body.subject], ['live1@seller.example', 'inst-email-2', 'Re: Faster replies']);
  // LinkedIn touch goes to the operator's automation webhook three hours after the first email
  await require('../../server/services/linkedin').processDue(new Date(now.getTime() + 4 * 3600000), 'live');
  const li = find('/linkedin-hook').filter((x) => x.body && x.body.action === 'connection_request');
  assert.equal(li.length, 1);
  assert.equal(li[0].body.lead.linkedin_url, lead.person_linkedin);
});

test('L07 Anthropic messages API is called with x-api-key and anthropic-version headers', async () => {
  const r = await call('POST', '/providers/connect', { token: tok.admin, body: { provider: 'llm', mode: 'live', secret: 'anth-key', config: { kind: 'anthropic', baseUrl: `${mockBase}/anthropic`, model: 'claude-haiku-5-5' } } });
  assert.equal(r.body.test.ok, true);
  const res = await require('../../server/agents/replyAgent').classify('Please send pricing, we want a call.');
  assert.equal(res.classifier, 'llm');
  assert.equal(res.label, 'interested');
});

test('L08 when the LLM keeps returning invalid output the system falls back to the built-in engines', async () => {
  await call('POST', '/providers/connect', { token: tok.admin, body: { provider: 'llm', mode: 'live', secret: 'llm-key', config: { kind: 'openai_compatible', baseUrl: `${mockBase}/llm`, model: 'mock-model-1' }, test: false } });
  process.env.LLM_MOCK_BROKEN = '1';
  const res = await require('../../server/agents/replyAgent').classify('Not interested, thanks.');
  assert.equal(res.classifier, 'builtin');
  assert.equal(res.label, 'not_interested');
  delete process.env.LLM_MOCK_BROKEN;
});

test('L09 live campaigns are checked by the maintenance loop: bounces over the limit pause the campaign and call the Instantly pause endpoint (DEF-14)', async () => {
  await call('PATCH', '/settings', { token: tok.admin, body: { min_sample_sends: 5 } });
  const token = require('../../server/config').getSecrets().webhookToken;
  const post = (b) => call('POST', '/webhooks/instantly', { body: b, headers: { 'X-AIOBO-Token': token } });
  const leads = await ctx.db.query(`SELECT * FROM leads WHERE campaign_id = $1 AND external_lead_id IS NOT NULL ORDER BY added_at`, [id]);
  assert.ok(leads.length >= 5);
  const t0 = Date.now();
  for (const [i, l] of leads.slice(0, 5).entries()) {
    await post({ event_type: 'email_sent', timestamp: new Date(t0 + i * 1000).toISOString(), campaign_id: 'inst-cmp-1', lead_email: l.email, email_account: 'live1@seller.example', step: l.current_step + 1, email_id: `l09-${i}` });
  }
  await post({ event_type: 'email_bounced', timestamp: new Date(t0 + 9000).toISOString(), campaign_id: 'inst-cmp-1', lead_email: leads[1].email, email_account: 'live1@seller.example', bounce_type: 'hard', email_id: 'l09-b' });
  assert.equal((await ctx.db.one('SELECT status FROM campaigns WHERE campaign_id = $1', [id])).status, 'running');
  // the bounce event carries its own email id, not the sent email's: the lead's latest email is marked (DEF-15)
  assert.equal(Number(await ctx.db.value('SELECT count(*) FROM sends WHERE campaign_id = $1 AND bounced', [id])), 1);
  await require('../../server/services/maintenance').runOnce();
  const c = await ctx.db.one('SELECT status, paused_reason FROM campaigns WHERE campaign_id = $1', [id]);
  assert.equal(c.status, 'paused');
  assert.match(c.paused_reason, /Bounce rate/);
  assert.equal(find('/instantly/campaigns/inst-cmp-1/pause').length, 1);
});

test('L10 sandbox and live data never mix: live sending is refused while Claude research is in sandbox mode, and a sandbox campaign stays simulated after keys are added (DEF-17)', async () => {
  const set = (provider, mode, extra = {}) => call('POST', '/providers/connect', { token: tok.admin, body: { provider, mode, test: false, ...extra } });
  await set('research', 'sandbox');
  const c = (await call('POST', '/campaigns', { token: tok.owner, body: campaignBody(ctx.base, 'routewise', { max_leads: 6, cadence: '3, 4' }) })).body.campaign;
  await call('PATCH', `/campaigns/${c.campaign_id}`, { token: tok.owner, body: { icp_definition: { product: 'Route planning', industry: 'Logistics', buyer_roles: ['Fleet Manager'], pain_points: ['Late deliveries'], company_size_buckets: ['51-200'] } } });
  const refused = await call('POST', `/campaigns/${c.campaign_id}/launch`, { token: tok.owner });
  assert.equal(refused.status, 409);
  assert.match(refused.body.error.message, /Claude research is still in sandbox mode/);
  assert.equal((await ctx.db.one('SELECT status FROM campaigns WHERE campaign_id = $1', [c.campaign_id])).status, 'draft');
  // launched while Instantly is in sandbox mode, then Instantly and Claude research are connected again
  await set('instantly', 'sandbox');
  assert.equal((await call('POST', `/campaigns/${c.campaign_id}/launch`, { token: tok.owner })).status, 200);
  await set('instantly', 'live', { secret: 'inst-key', config: { baseUrl: `${mockBase}/instantly` } });
  await set('research', 'live', { secret: 'research-key', config: { baseUrl: `${mockBase}/research` } });
  const before = { research: find('/research/messages').length, inst: find('/instantly/campaigns').length, li: find('/linkedin-hook').length };
  const state = () => ctx.db.one('SELECT stage, status, paused_reason FROM campaigns WHERE campaign_id = $1', [c.campaign_id]);
  const toReview = () => ctx.jobs.drain({ timeoutMs: 30000, until: async () => { const x = await state(); return x.stage === 'review' || x.status === 'paused'; } });
  await toReview();
  // a small sandbox list can (correctly) trip the 30% risky-address rule; the operator reviews and resumes
  if ((await state()).status === 'paused') { assert.match((await state()).paused_reason, /risky/); await call('POST', `/campaigns/${c.campaign_id}/resume`, { token: tok.owner }); await toReview(); }
  assert.equal((await state()).stage, 'review');
  await call('POST', '/inboxes', { token: tok.admin, body: { emails: 'sim1@seller.example\nsim2@seller.example', age_days: 40 } });
  await call('POST', `/campaigns/${c.campaign_id}/sequences/approve`, { token: tok.owner, body: { all: true } });
  assert.equal((await call('POST', `/campaigns/${c.campaign_id}/start-sending`, { token: tok.owner })).status, 200);
  await ctx.jobs.drain({ timeoutMs: 30000, until: async () => (await ctx.db.one('SELECT stage FROM campaigns WHERE campaign_id = $1', [c.campaign_id])).stage === 'sending' });
  await call('POST', '/sandbox/advance-day', { token: tok.owner, body: { days: 1 } });
  await call('POST', '/sandbox/advance-day', { token: tok.owner, body: { days: 1 } });
  const camp = await ctx.db.one('SELECT provider_mode, external_campaign_id FROM campaigns WHERE campaign_id = $1', [c.campaign_id]);
  assert.equal(camp.provider_mode, 'sandbox');
  assert.match(camp.external_campaign_id, /^sbx-/);
  assert.ok(Number(await ctx.db.value('SELECT count(*) FROM sends WHERE campaign_id = $1', [c.campaign_id])) > 0, 'the simulation sent emails');
  assert.deepEqual({ research: find('/research/messages').length, inst: find('/instantly/campaigns').length, li: find('/linkedin-hook').length }, before);
});
