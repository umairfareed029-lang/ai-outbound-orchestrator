'use strict';
// The outbound pipeline (SDD 1.2): scrape -> ICP -> fetch leads -> verify -> write copy -> human review
// -> launch in Instantly -> send -> LinkedIn touch -> replies. Every stage is an idempotent job.
const { db } = require('../db');
const jobs = require('./jobQueue');
const providers = require('./providers');
const settings = require('./settings');
const audit = require('./audit');
const notifier = require('./notifier');
const storage = require('./storage');
const leadCsv = require('./leadCsv');
const compliance = require('./compliance');
const allocation = require('./allocation');
const clock = require('./clock');
const scraper = require('../connectors/scraper');
const normalizeLead = require('../connectors/normalize').lead;
const icpAgent = require('../agents/icpAgent');
const copyAgent = require('../agents/copyAgent');
const { AppError, badRequest, conflict } = require('../utils/errors');

const getCampaign = (id, q) => (q || db()).one('SELECT * FROM campaigns WHERE campaign_id = $1', [id]);

async function setStage(id, stage, extra = {}) {
  const sets = ['stage = $2', 'updated_at = now()'];
  const vals = [id, stage];
  for (const [k, v] of Object.entries(extra)) { vals.push(v); sets.push(`${k} = $${vals.length}`); }
  await db().query(`UPDATE campaigns SET ${sets.join(', ')} WHERE campaign_id = $1`, vals);
}

async function pauseCampaign(id, reason, actorId = null, auto = false) {
  const c = await getCampaign(id);
  if (!c || c.status === 'paused' || c.status === 'done') return c;
  await db().query(`UPDATE campaigns SET status = 'paused', paused_reason = $2, updated_at = now() WHERE campaign_id = $1`, [id, reason]);
  if (c.external_campaign_id && c.provider_mode === 'live') {
    try { await (await providers.connector('instantly')).pause(c.external_campaign_id); } catch (e) { await audit.log({ campaignId: id, entityType: 'campaign', entityId: id, action: 'instantly_pause_failed', prompt: 'pause campaign', response: e.message }); }
  }
  await audit.log({ campaignId: id, entityType: 'campaign', entityId: id, action: auto ? 'auto_pause' : 'pause', prompt: auto ? 'Automatic safety rule' : 'Operator request', response: reason, actorId });
  if (auto) await notifier.notify({ level: 'critical', kind: 'campaign_paused', campaignId: id, link: `/campaigns/${id}`, title: `Campaign "${c.name}" was paused automatically`, body: reason, dedupeKey: `auto_pause:${id}:${reason.slice(0, 60)}` });
  return getCampaign(id);
}

async function resumeCampaign(id, actorId) {
  const c = await getCampaign(id);
  if (!c || c.status !== 'paused') throw conflict('Only a paused campaign can be resumed.');
  await db().query(`UPDATE campaigns SET status = 'running', paused_reason = NULL, updated_at = now() WHERE campaign_id = $1`, [id]);
  if (c.external_campaign_id && c.provider_mode === 'live' && c.stage === 'sending') await (await providers.connector('instantly')).activate(c.external_campaign_id);
  await audit.log({ campaignId: id, entityType: 'campaign', entityId: id, action: 'resume', prompt: 'Operator request', response: `Resumed at stage ${c.stage}`, actorId });
  return getCampaign(id);
}

// ---------- Analyze: scrape + ICP (run inline so the console can show the result immediately) ----------

async function runInline(job, attempts = 2) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    await jobs.run({ ...job, retry_count: i, max_retries: 0, silent: true });
    const j = await db().one('SELECT * FROM jobs WHERE job_id = $1', [job.job_id]);
    if (j.status === 'done') return j;
    lastErr = j.last_error;
    if (i + 1 < attempts) await db().query(`UPDATE jobs SET status='queued', retry_count = $2, finished_at = NULL WHERE job_id = $1`, [job.job_id, i + 1]);
  }
  const e = new AppError(422, 'analysis_failed', lastErr || 'Analysis failed');
  throw e;
}

jobs.register('scrape', async (job) => {
  const c = await getCampaign(job.campaign_id);
  const f = (await settings.get('sandbox_failures')) || {};
  if (f.scrape_fail) throw Object.assign(new Error('scraper: page returned only a JavaScript loader (injected failure)'), { retryable: false });
  const profile = await scraper.fetchSite(c.website_input);
  await db().query('UPDATE campaigns SET website_profile = $2::jsonb, updated_at = now() WHERE campaign_id = $1', [c.campaign_id, JSON.stringify(profile)]);
  await audit.log({ campaignId: c.campaign_id, entityType: 'campaign', entityId: c.campaign_id, action: 'website_scrape', prompt: `GET ${c.website_input}`, response: `Fetched ${profile.pages.length} page(s), ${profile.word_count} words, ${profile.facts.length} quotable facts.`, sourceUrl: profile.url, model: 'scraper-v1' });
  return { result: { pages: profile.pages, words: profile.word_count, facts: profile.facts.length } };
});

jobs.register('icp', async (job) => {
  const c = await getCampaign(job.campaign_id);
  const out = await icpAgent.infer({ profile: c.website_profile || {}, region: c.region, campaignId: c.campaign_id });
  await db().query(
    `UPDATE campaigns SET icp_definition = $2::jsonb, icp_confidence = $3, icp_source = $4, stage = 'analyzed', updated_at = now() WHERE campaign_id = $1`,
    [c.campaign_id, JSON.stringify(out.icp), out.confidence, out.source],
  );
  return { result: { confidence: out.confidence, source: out.source } };
});

async function analyze(campaignId) {
  const c = await getCampaign(campaignId);
  if (!c) throw new AppError(404, 'not_found', 'Campaign not found.');
  if (c.status !== 'draft') throw conflict('The website can only be analysed before the campaign is launched.');
  const n = Number(await db().value('SELECT count(*) FROM jobs WHERE campaign_id = $1 AND stage = $2', [campaignId, 'scrape'])) + 1;
  const scrapeJob = await jobs.enqueue({ campaignId, stage: 'scrape', key: `${campaignId}:scrape:${n}`, maxRetries: 0, delayMs: 3600000 });
  try {
    await runInline(scrapeJob, 2);
  } catch (e) {
    await notifier.notify({ level: 'warning', kind: 'analysis_failed', campaignId, link: `/campaigns/new?id=${campaignId}`, title: 'Website analysis failed', body: `${e.message}. Pick an ICP template or fill the ICP fields by hand.`, dedupeKey: `analysis_failed:${scrapeJob.job_id}` });
    throw new AppError(422, 'analysis_failed', `We could not read this website (${e.message.replace(/^scraper: /, '')}). Choose a suggested ICP below or enter it manually.`, { templates: icpAgent.templates(c.region) });
  }
  const icpJob = await jobs.enqueue({ campaignId, stage: 'icp', key: `${campaignId}:icp:${n}`, maxRetries: 0, delayMs: 3600000 });
  await runInline(icpJob, 1);
  const updated = await getCampaign(campaignId);
  const low = Number(updated.icp_confidence) < 0.5;
  return { campaign: updated, lowConfidence: low, templates: low ? icpAgent.templates(c.region) : undefined };
}

// ---------- Launch: fetch -> verify -> copy ----------

async function launch(campaignId, actorId) {
  const c = await getCampaign(campaignId);
  if (!c) throw new AppError(404, 'not_found', 'Campaign not found.');
  if (c.status !== 'draft') throw conflict('This campaign has already been launched.');
  const icp = c.icp_definition;
  if (!icp || !icp.buyer_roles || !icp.buyer_roles.length) throw badRequest('Analyse the website or fill in the ICP (at least one buyer role) before launching.');
  const mode = (await providers.isLive('instantly')) ? 'live' : 'sandbox';
  if (mode === 'live') {
    const missing = [];
    for (const name of requiredLiveProviders(c)) if (!(await providers.isLive(name))) missing.push(providers.CATALOG[name].label);
    if (missing.length) throw conflict(`Instantly is live, so this campaign would send real emails, but ${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} still in sandbox mode. Connect ${missing.length > 1 ? 'them' : 'it'} on the Providers page first, or switch Instantly back to sandbox to test with fictional leads.`);
  }
  await db().query(
    `UPDATE campaigns SET status = 'running', stage = 'sourcing', launched_at = now(), provider_mode = $2, updated_at = now() WHERE campaign_id = $1`,
    [campaignId, mode],
  );
  await jobs.enqueue({ campaignId, stage: 'fetch', key: `${campaignId}:fetch` });
  await audit.log({ campaignId, entityType: 'campaign', entityId: campaignId, action: 'launch', prompt: 'Operator launched the pipeline', response: `Sending mode: ${mode}. ICP roles: ${icp.buyer_roles.join(', ')}`, actorId });
  return getCampaign(campaignId);
}

async function insertLeads(campaign, leads) {
  const existing = await db().query('SELECT lower(email) AS e FROM leads WHERE campaign_id = $1 AND email IS NOT NULL', [campaign.campaign_id]);
  const have = new Set(existing.map((r) => r.e));
  const suppressed = await compliance.suppressedSet(leads.map((l) => l.email));
  let inserted = 0; let skippedSuppressed = 0; let skippedDuplicate = 0; let noEmail = 0;
  for (const raw of leads) {
    const l = normalizeLead(raw);
    if (l.email && suppressed.has(compliance.hashOf(l.email))) { skippedSuppressed++; continue; }
    if (l.email && have.has(l.email)) { skippedDuplicate++; continue; }
    if (!l.email) noEmail++;
    await db().query(
      `INSERT INTO leads(campaign_id, first_name, last_name, title, company_name, company_website, company_linkedin, person_linkedin, email,
         city, country, industry, company_size_bucket, source, external_id, search_link, research, verification_status, verification_result)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,$18,$19)
       ON CONFLICT DO NOTHING`,
      [campaign.campaign_id, l.first_name || 'Unknown', l.last_name, l.title, l.company_name, l.company_website, l.company_linkedin, l.person_linkedin, l.email,
        l.city, l.country, l.industry, l.company_size_bucket, l.source, l.external_id, l.search_link, JSON.stringify(l.research || []),
        l.email ? null : 'invalid', l.email ? null : 'no_email'],
    );
    if (l.email) have.add(l.email);
    inserted++;
  }
  return { inserted, skippedSuppressed, skippedDuplicate, noEmail };
}

async function snapshot(campaignId, kind, where = '') {
  const rows = await db().query(`SELECT * FROM leads WHERE campaign_id = $1 ${where} ORDER BY added_at`, [campaignId]);
  if (rows.length) await storage.save(campaignId, kind, leadCsv.exportCsv(rows), rows.length);
}

const sandboxSeed = (c) => `${c.campaign_id}`;

// A campaign is either wholly simulated or wholly live: it is live when Instantly was connected at launch, and then
// every provider it calls must be live; a sandbox campaign uses only sandbox providers. Fictional leads therefore
// never reach a real verification or sending account, and real leads are never sent from a simulation (DEF-17).
async function dataConnector(c, name) {
  return providers.connectorFor(name, c.provider_mode);
}

// Providers a live campaign needs before launch, by lead source.
function requiredLiveProviders(c) {
  const need = ['millionverifier'];
  if (c.lead_source !== 'ampleleads') need.push('apollo');
  if (c.lead_source !== 'apollo') need.push('ampleleads');
  return need;
}

jobs.register('fetch', async (job) => {
  const c = await getCampaign(job.campaign_id);
  const p = job.payload;
  const icp = c.icp_definition;
  const have = Number(await db().value('SELECT count(*) FROM leads WHERE campaign_id = $1', [c.campaign_id]));
  const target = Math.max(0, c.max_leads - (p.counted === undefined ? have : p.counted));
  if (p.counted === undefined) p.counted = have; // leads imported from CSV before launch count towards max_leads
  if (!p.plan) {
    const apolloShare = c.lead_source === 'apollo' ? target : c.lead_source === 'both' ? Math.ceil(target / 2) : 0;
    p.plan = { apollo: apolloShare, ampleleads: target - apolloShare };
    p.done = { apollo: 0, ampleleads: 0 };
    p.apolloFailures = 0;
  }
  const searchLink = (await providers.connector('apollo')).searchLink(icp, c.region); // builds a URL only, no data
  if (!c.search_link) await db().query('UPDATE campaigns SET search_link = $2 WHERE campaign_id = $1', [c.campaign_id, searchLink]);

  // Apollo part (error case B: backoff, then switch to AmpleLeads after repeated failures)
  if (p.plan.apollo > p.done.apollo) {
    try {
      const apollo = await dataConnector(c, 'apollo');
      const leads = await apollo.search({ icp, region: c.region, maxLeads: p.plan.apollo - p.done.apollo, seed: sandboxSeed(c) });
      const r = await insertLeads(c, leads);
      p.done.apollo = p.plan.apollo;
      p.stats = { ...(p.stats || {}), apollo: r };
      p.apolloFailures = 0;
    } catch (e) {
      p.apolloFailures = (p.apolloFailures || 0) + 1;
      if (!e.retryable || p.apolloFailures < 3) throw e;
      p.plan.ampleleads += p.plan.apollo - p.done.apollo;
      p.plan.apollo = p.done.apollo;
      p.switchedToAmpleleads = true;
      await audit.log({ campaignId: c.campaign_id, entityType: 'campaign', entityId: c.campaign_id, action: 'provider_fallback', prompt: `Apollo failed ${p.apolloFailures} times: ${e.message}`, response: 'Switched the remaining leads to AmpleLeads.' });
      await notifier.notify({ level: 'warning', kind: 'provider_fallback', campaignId: c.campaign_id, link: `/campaigns/${c.campaign_id}/jobs`, title: 'Apollo is failing, switched to AmpleLeads', body: e.message, dedupeKey: `fallback:${job.job_id}` });
    }
  }

  // AmpleLeads part (asynchronous: start a run, poll, then download; error case C after 48 hours)
  if (p.plan.ampleleads > p.done.ampleleads) {
    const amp = await dataConnector(c, 'ampleleads');
    const s = await settings.all();
    if (!p.runId) {
      const run = await amp.start({ searchLink, count: p.plan.ampleleads, name: `AI-OBO ${c.name}`.slice(0, 60) });
      p.runId = run.runId;
      p.runStartedAt = Date.now();
      p.polls = 0;
      job.external_job_id = run.runId;
      return { again: true, delayMs: amp.sandbox ? 1000 : s.ampleleads_poll_minutes * 60000 };
    }
    const st = await amp.status(p.runId);
    p.polls += 1;
    // in sandbox each poll stands for 12 hours, so the 48 hour timeout is reached after 4 polls
    const elapsedHours = amp.sandbox ? p.polls * 12 : (Date.now() - p.runStartedAt) / 3600000;
    if (st.status === 'completed') {
      const leads = await amp.results(p.runId, searchLink, p.plan.ampleleads - p.done.ampleleads, { icp, region: c.region, seed: sandboxSeed(c) });
      const r = await insertLeads(c, leads);
      p.done.ampleleads = p.plan.ampleleads;
      p.stats = { ...(p.stats || {}), ampleleads: r };
    } else if (st.status === 'failed' || elapsedHours >= s.ampleleads_timeout_hours) {
      const missing = p.plan.ampleleads - p.done.ampleleads;
      let partial = { inserted: 0 };
      try {
        const apollo = await dataConnector(c, 'apollo');
        partial = await insertLeads(c, await apollo.search({ icp, region: c.region, maxLeads: missing, seed: `${sandboxSeed(c)}:partial` }));
      } catch (e) {
        partial.error = e.message;
      }
      p.done.ampleleads = p.plan.ampleleads;
      p.stats = { ...(p.stats || {}), ampleleadsTimeout: { elapsedHours, partialFromApollo: partial } };
      await audit.log({ campaignId: c.campaign_id, entityType: 'campaign', entityId: c.campaign_id, action: 'ampleleads_timeout', prompt: `Run ${p.runId} not ready after ${Math.round(elapsedHours)} hours (status ${st.status})`, response: `Continued with a partial list from Apollo: ${partial.inserted} leads.` });
      await notifier.notify({ level: 'warning', kind: 'ampleleads_timeout', campaignId: c.campaign_id, link: `/campaigns/${c.campaign_id}`, title: 'AmpleLeads run did not finish in time', body: `The campaign continues with a partial list (${partial.inserted} leads from Apollo).`, dedupeKey: `amp_timeout:${p.runId}` });
    } else {
      return { again: true, delayMs: amp.sandbox ? 1000 : s.ampleleads_poll_minutes * 60000 };
    }
  }

  const total = Number(await db().value('SELECT count(*) FROM leads WHERE campaign_id = $1', [c.campaign_id]));
  await db().query(`UPDATE campaigns SET lead_count = $2, stage = 'verifying', updated_at = now() WHERE campaign_id = $1`, [c.campaign_id, total]);
  await snapshot(c.campaign_id, 'raw_leads');
  return {
    result: { leads: total, ...p.stats, switchedToAmpleleads: Boolean(p.switchedToAmpleleads) },
    onDone: () => jobs.enqueue({ campaignId: c.campaign_id, stage: 'verify', key: `${c.campaign_id}:verify` }),
  };
});

jobs.register('fetch:failed', async (job, err) => {
  await pauseCampaign(job.campaign_id, `Lead sourcing failed: ${err.message}. Fix the provider and retry the job.`, null, true);
});

// ---------- Verify (error case D: more than 30% risky -> re-verify once, then pause) ----------

const BATCH_VERIFY = 50;

jobs.register('verify', async (job) => {
  const c = await getCampaign(job.campaign_id);
  const p = job.payload;
  const verifier = await dataConnector(c, 'millionverifier');
  const pending = await db().query(
    `SELECT lead_id, email FROM leads WHERE campaign_id = $1 AND email IS NOT NULL AND verification_status IS NULL ORDER BY added_at LIMIT ${BATCH_VERIFY}`,
    [c.campaign_id],
  );
  for (const l of pending) {
    const r = await verifier.verify(l.email);
    await db().query(`UPDATE leads SET verification_status = $2, verification_result = $3, verified_at = now() WHERE lead_id = $1`, [l.lead_id, r.status, r.result]);
  }
  if (pending.length === BATCH_VERIFY) return { again: true };

  const s = await settings.all();
  const counts = await db().one(
    `SELECT count(*) FILTER (WHERE verification_status = 'valid')::int AS valid, count(*) FILTER (WHERE verification_status = 'risky')::int AS risky,
            count(*) FILTER (WHERE verification_status = 'invalid')::int AS invalid, count(*) FILTER (WHERE email IS NOT NULL)::int AS with_email
     FROM leads WHERE campaign_id = $1`,
    [c.campaign_id],
  );
  const riskyRate = counts.with_email ? counts.risky / counts.with_email : 0;
  if (riskyRate > s.risky_max_rate && !p.reverified) {
    p.reverified = true;
    p.firstRiskyRate = riskyRate;
    await db().query(`UPDATE leads SET verification_status = NULL WHERE campaign_id = $1 AND verification_status = 'risky'`, [c.campaign_id]);
    await audit.log({ campaignId: c.campaign_id, entityType: 'campaign', entityId: c.campaign_id, action: 'reverify', prompt: `Risky rate ${(riskyRate * 100).toFixed(1)}% > ${(s.risky_max_rate * 100).toFixed(0)}%`, response: `Re-verifying ${counts.risky} risky addresses once.` });
    return { again: true, delayMs: 500 };
  }
  await snapshot(c.campaign_id, 'verified_leads', `AND verification_status = 'valid'`);
  if (riskyRate > s.risky_max_rate) {
    await setStage(c.campaign_id, 'writing');
    await pauseCampaign(c.campaign_id, `${(riskyRate * 100).toFixed(0)}% of addresses are risky or unknown (limit ${(s.risky_max_rate * 100).toFixed(0)}%), even after re-verification. Review the list before continuing; only valid addresses will be used.`, null, true);
  } else {
    await setStage(c.campaign_id, 'writing');
  }
  return {
    result: { ...counts, riskyRate: Number(riskyRate.toFixed(3)), reverified: Boolean(p.reverified) },
    onDone: () => jobs.enqueue({ campaignId: c.campaign_id, stage: 'copy', key: `${c.campaign_id}:copy` }),
  };
});

// ---------- Copy (batches of 25, then human review) ----------

const BATCH_COPY = 25;

jobs.register('copy', async (job) => {
  const c = await getCampaign(job.campaign_id);
  const sender = await settings.get('sender_name');
  const statuses = c.include_risky ? ['valid', 'risky'] : ['valid'];
  const leads = await db().query(
    `SELECT l.* FROM leads l LEFT JOIN email_sequences s ON s.lead_id = l.lead_id
     WHERE l.campaign_id = $1 AND l.verification_status = ANY($2::text[]) AND s.sequence_id IS NULL AND l.status = 'pending'
     ORDER BY l.added_at LIMIT ${BATCH_COPY}`,
    [c.campaign_id, statuses],
  );
  for (const lead of leads) {
    if (await compliance.isSuppressed(lead.email)) continue;
    const seq = await copyAgent.write({ lead, campaign: c, sender });
    await db().tx(async (tx) => {
      await tx.query(
        `INSERT INTO email_sequences(lead_id, subject, first_line, body, cta_text, followups, source_snippet, source_url, grounded, checks, generator, model)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10::jsonb,$11,$12) ON CONFLICT (lead_id) DO NOTHING`,
        [lead.lead_id, seq.subject.slice(0, 150), seq.first_line, seq.body, (seq.cta_text || '').slice(0, 300), JSON.stringify(seq.followups), seq.source_snippet, seq.source_url, seq.grounded, JSON.stringify(seq.checks), seq.generator, seq.model],
      );
      await tx.query('UPDATE leads SET notes = $2 WHERE lead_id = $1', [lead.lead_id, seq.notes]);
    });
  }
  if (leads.length === BATCH_COPY) return { again: true };
  const n = Number(await db().value('SELECT count(*) FROM email_sequences s JOIN leads l ON l.lead_id = s.lead_id WHERE l.campaign_id = $1', [c.campaign_id]));
  await setStage(c.campaign_id, 'review');
  await notifier.notify({ level: 'info', kind: 'review_ready', campaignId: c.campaign_id, link: `/campaigns/${c.campaign_id}/sequences`, title: `${n} email sequences are ready for review`, body: `Campaign "${c.name}". Approve the copy, then start sending.`, dedupeKey: `review_ready:${c.campaign_id}` });
  return { result: { sequences: n } };
});

// ---------- Start sending: allocate inboxes, create the Instantly campaign, upload, activate ----------

async function startSending(campaignId, actorId) {
  const c = await getCampaign(campaignId);
  if (!c) throw new AppError(404, 'not_found', 'Campaign not found.');
  if (c.stage !== 'review') throw conflict('Sending can start once the sequences are ready for review.');
  if (c.status === 'paused') throw conflict('Resume the campaign before starting to send.');
  const approved = Number(await db().value(
    `SELECT count(*) FROM email_sequences s JOIN leads l ON l.lead_id = s.lead_id WHERE l.campaign_id = $1 AND s.approved`, [campaignId],
  ));
  if (!approved) throw badRequest('Approve at least one email sequence first.');
  const now = await clock.now(c.provider_mode);
  const p = await allocation.plan(c, approved, now);
  if (!p.chosen.length) throw conflict('No free sending inboxes. Add inboxes on the Inboxes page first.');
  await allocation.assign(c, approved, now);
  await setStage(campaignId, 'launching');
  await jobs.enqueue({ campaignId, stage: 'launch', key: `${campaignId}:launch` });
  await audit.log({ campaignId, entityType: 'campaign', entityId: campaignId, action: 'start_sending', prompt: 'Operator started sending', response: `${approved} approved sequences`, actorId });
  return { campaign: await getCampaign(campaignId), plan: p };
}

jobs.register('launch', async (job) => {
  const c = await getCampaign(job.campaign_id);
  const instantly = await providers.connectorFor('instantly', c.provider_mode);
  const inboxes = await db().query('SELECT * FROM inboxes WHERE campaign_id = $1 ORDER BY warmup_started_at', [c.campaign_id]);
  const gaps = c.cadence_config.gaps || [];
  if (!c.external_campaign_id) {
    const s = await settings.all();
    const now = await clock.now(c.provider_mode);
    const dailyLimit = inboxes.reduce((sum, i) => sum + allocation.effectiveLimit(i, now, s), 0) || 1;
    const created = await instantly.createCampaign({ name: `${c.name} (AI-OBO)`.slice(0, 100), schedule: c.schedule, gaps, inboxes: inboxes.map((i) => i.email_address), dailyLimit });
    await db().query('UPDATE campaigns SET external_campaign_id = $2 WHERE campaign_id = $1', [c.campaign_id, created.id]);
    c.external_campaign_id = created.id;
    await audit.log({ campaignId: c.campaign_id, entityType: 'campaign', entityId: c.campaign_id, action: 'instantly_campaign_created', prompt: JSON.stringify(instantly.campaignBody({ name: c.name, schedule: c.schedule, gaps, inboxes: inboxes.map((i) => i.email_address), dailyLimit })), response: `Campaign id ${created.id}` });
  }
  // upload approved leads that are not uploaded yet, 1000 per request (idempotent on retry)
  for (;;) {
    const rows = await db().query(
      `SELECT l.*, row_to_json(s.*) AS sequence FROM leads l JOIN email_sequences s ON s.lead_id = l.lead_id
       WHERE l.campaign_id = $1 AND s.approved AND l.external_lead_id IS NULL AND l.status = 'pending' ORDER BY l.added_at LIMIT 1000`,
      [c.campaign_id],
    );
    if (!rows.length) break;
    const suppressed = await compliance.suppressedSet(rows.map((r) => r.email));
    const items = rows.filter((r) => !suppressed.has(compliance.hashOf(r.email))).map((r) => ({ lead: r, sequence: r.sequence }));
    const problems = leadCsv.validateForUpload(items);
    if (problems.length) throw Object.assign(new Error(`Upload validation failed: ${problems.slice(0, 5).join('; ')}`), { retryable: false });
    for (const r of rows.filter((x) => suppressed.has(compliance.hashOf(x.email)))) await db().query(`UPDATE leads SET status = 'unsubscribed' WHERE lead_id = $1`, [r.lead_id]);
    if (!items.length) continue;
    const res = await instantly.addLeads(c.external_campaign_id, items);
    const byEmail = new Map((res.created || []).map((x) => [String(x.email).toLowerCase(), x.id]));
    const now = await clock.now(c.provider_mode);
    for (const it of items) {
      const extId = byEmail.get(it.lead.email.toLowerCase()) || `uploaded:${it.lead.lead_id}`;
      await db().query(`UPDATE leads SET external_lead_id = $2, status = 'uploaded', uploaded_at = now(), next_due_at = $3 WHERE lead_id = $1`, [it.lead.lead_id, extId, now.toISOString()]);
    }
    await audit.log({ campaignId: c.campaign_id, entityType: 'campaign', entityId: c.campaign_id, action: 'instantly_upload', prompt: `Upload ${items.length} leads`, response: `uploaded=${res.uploaded}, skipped=${res.skipped}, in_blocklist=${res.inBlocklist}` });
  }
  const publicUrl = (await settings.get('public_url')) || require('../config').publicUrl;
  if (c.provider_mode === 'live' && publicUrl && !job.payload.webhook) {
    const { webhookToken } = require('../config').getSecrets();
    const w = await instantly.createWebhook({ url: `${publicUrl.replace(/\/$/, '')}/api/v1/webhooks/instantly`, token: webhookToken, campaignId: c.external_campaign_id });
    job.payload.webhook = w.id;
  }
  await instantly.activate(c.external_campaign_id);
  const now = await clock.now(c.provider_mode);
  await setStage(c.campaign_id, 'sending', { sending_started_at: now.toISOString() });
  const uploaded = Number(await db().value(`SELECT count(*) FROM leads WHERE campaign_id = $1 AND external_lead_id IS NOT NULL`, [c.campaign_id]));
  await notifier.notify({ level: 'info', kind: 'sending_started', campaignId: c.campaign_id, link: `/campaigns/${c.campaign_id}`, title: `Campaign "${c.name}" is sending`, body: `${uploaded} leads uploaded${c.provider_mode === 'sandbox' ? ' to the sandbox sender' : ' to Instantly'}.`, dedupeKey: `sending:${c.campaign_id}` });
  return { result: { externalCampaignId: c.external_campaign_id, uploaded, webhook: job.payload.webhook || null } };
});

jobs.register('launch:failed', async (job, err) => {
  await pauseCampaign(job.campaign_id, `Launch in Instantly failed: ${err.message}`, null, true);
});

module.exports = { analyze, launch, startSending, pauseCampaign, resumeCampaign, insertLeads, getCampaign, setStage };
