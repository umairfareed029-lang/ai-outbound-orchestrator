'use strict';
// The outbound pipeline (SDD 1.2): scrape -> ICP -> find leads (Claude research) -> check emails -> write copy
// -> automatic start (or human review) -> launch in Instantly -> send -> LinkedIn touch -> replies.
// Every stage is an idempotent job.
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
const emailRules = require('../connectors/emailRules');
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

// ---------- Launch: find leads -> check emails -> copy ----------

async function launch(campaignId, actorId) {
  const c = await getCampaign(campaignId);
  if (!c) throw new AppError(404, 'not_found', 'Campaign not found.');
  if (c.status !== 'draft') throw conflict('This campaign has already been launched.');
  const icp = c.icp_definition;
  if (!icp || !icp.buyer_roles || !icp.buyer_roles.length) throw badRequest('Analyse the website or fill in the ICP (at least one buyer role) before launching.');
  const mode = (await providers.isLive('instantly')) ? 'live' : 'sandbox';
  if (mode === 'live') {
    const missing = [];
    for (const name of requiredLiveProviders()) if (!(await providers.isLive(name))) missing.push(providers.CATALOG[name].label);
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
  const existing = await db().query(
    'SELECT lower(email) AS e, lower(first_name) AS f, lower(last_name) AS l, lower(company_name) AS c FROM leads WHERE campaign_id = $1',
    [campaign.campaign_id],
  );
  const have = new Set(existing.filter((r) => r.e).map((r) => r.e));
  const personKey = (f, l, c) => `${String(f || '').toLowerCase()}|${String(l || '').toLowerCase()}|${String(c || '').toLowerCase()}`;
  const people = new Set(existing.map((r) => personKey(r.f, r.l, r.c)));
  const suppressed = await compliance.suppressedSet(leads.map((l) => l.email));
  let inserted = 0; let skippedSuppressed = 0; let skippedDuplicate = 0; let noEmail = 0;
  for (const raw of leads) {
    const l = normalizeLead(raw);
    if (l.email && suppressed.has(compliance.hashOf(l.email))) { skippedSuppressed++; continue; }
    const pk = personKey(l.first_name, l.last_name, l.company_name);
    if ((l.email && have.has(l.email)) || (l.company_name && people.has(pk))) { skippedDuplicate++; continue; }
    if (!l.email) noEmail++;
    await db().query(
      `INSERT INTO leads(campaign_id, first_name, last_name, title, company_name, company_website, company_linkedin, person_linkedin, email,
         city, country, industry, company_size_bucket, source, external_id, search_link, research, verification_status, verification_result, email_confidence)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,$18,$19,$20)
       ON CONFLICT DO NOTHING`,
      [campaign.campaign_id, l.first_name || 'Unknown', l.last_name, l.title, l.company_name, l.company_website, l.company_linkedin, l.person_linkedin, l.email,
        l.city, l.country, l.industry, l.company_size_bucket, l.source, l.external_id, l.search_link, JSON.stringify(l.research || []),
        l.email ? null : 'invalid', l.email ? null : 'no_email', l.email_confidence],
    );
    if (l.email) have.add(l.email);
    people.add(pk);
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
// Claude research must be live too; a sandbox campaign uses only sandbox providers. Fictional leads therefore never
// reach a real sending account, and real people are never contacted from a simulation (DEF-17).
async function dataConnector(c, name) {
  return providers.connectorFor(name, c.provider_mode);
}

// Providers a live campaign needs before launch (email checks are free and need no provider).
function requiredLiveProviders() {
  return ['research'];
}

// Company domains already in the campaign, so Claude research looks for new companies.
async function knownDomains(campaignId) {
  const rows = await db().query('SELECT DISTINCT company_website FROM leads WHERE campaign_id = $1 AND company_website IS NOT NULL LIMIT 1000', [campaignId]);
  return rows.map((r) => emailRules.domainOf(r.company_website)).filter(Boolean);
}

async function stopResearch(c, p, kind, detail) {
  p.stopped = kind;
  const title = kind === 'exhausted' ? 'Claude research found fewer leads than requested' : 'Claude research kept failing';
  const body = `${p.found} of ${p.target} leads found${detail ? ` (${detail})` : ''}. The campaign continues with the leads found so far.`;
  await audit.log({ campaignId: c.campaign_id, entityType: 'campaign', entityId: c.campaign_id, action: kind === 'exhausted' ? 'research_exhausted' : 'research_partial', prompt: `Find ${p.target} leads`, response: body });
  await notifier.notify({ level: 'warning', kind: kind === 'exhausted' ? 'research_exhausted' : 'research_failing', campaignId: c.campaign_id, link: `/campaigns/${c.campaign_id}/jobs`, title, body, dedupeKey: `research_${kind}:${c.campaign_id}` });
}

// Find leads: Claude research is asked for a batch of people at a time until max_leads is reached.
// Error case B: a failing batch is retried with backoff; after 3 failed batches in a row the campaign continues
// with the leads found so far, or pauses if none were found. Error case C: when 3 batches in a row find nobody new,
// research stops and the campaign continues with a partial list.
jobs.register('fetch', async (job) => {
  const c = await getCampaign(job.campaign_id);
  const p = job.payload;
  const s = await settings.all();
  if (p.counted === undefined) {
    // leads imported from CSV before launch count towards max_leads
    p.counted = Number(await db().value('SELECT count(*) FROM leads WHERE campaign_id = $1', [c.campaign_id]));
    p.target = Math.max(0, c.max_leads - p.counted);
    Object.assign(p, { found: 0, offset: 0, batches: 0, empty: 0, failures: 0, failedAttempts: 0, searches: 0, dropped: {} });
  }
  // retry_count is 0 on the first run and after the operator presses Retry: count failures afresh
  if (!job.retry_count) p.failures = 0;
  if (p.found < p.target && !p.stopped) {
    const research = await dataConnector(c, 'research');
    const want = Math.min(research.batchSize || 10, p.target - p.found);
    let out = null;
    try {
      out = await research.findLeads({ icp: c.icp_definition, region: c.region, count: want, exclude: await knownDomains(c.campaign_id), offset: p.offset, seed: sandboxSeed(c) });
      p.failures = 0;
      // only failures in a row count: a long run with an occasional rate limit must not use up the job's retries
      if (job.retry_count) { await db().query('UPDATE jobs SET retry_count = 0 WHERE job_id = $1', [job.job_id]); job.retry_count = 0; }
    } catch (e) {
      p.failures += 1;
      p.failedAttempts = (p.failedAttempts || 0) + 1;
      if (e.retryable !== false && p.failures < s.research_max_failed_batches) throw e; // retried with backoff
      if (!p.found) throw Object.assign(new Error(`${e.message} (no leads found after ${p.failures} attempts)`), { retryable: false });
      await stopResearch(c, p, 'failing', e.message);
    }
    if (out) {
      p.batches += 1;
      p.searches += out.searches || 0;
      p.offset += out.leads.length;
      for (const [k, n] of Object.entries(out.dropped || {})) p.dropped[k] = (p.dropped[k] || 0) + n;
      const r = await insertLeads(c, out.leads.slice(0, p.target - p.found));
      p.found += r.inserted;
      p.empty = r.inserted ? 0 : p.empty + 1;
      await audit.log({ campaignId: c.campaign_id, entityType: 'campaign', entityId: c.campaign_id, action: 'lead_research', prompt: out.prompt, response: `Batch ${p.batches}: ${out.leads.length} people with evidence, ${r.inserted} new, ${r.skippedDuplicate} duplicates, ${r.skippedSuppressed} suppressed; ${out.searches || 0} web searches${out.badOutput ? '; answer was not valid JSON' : ''}.`, model: out.model });
      if (p.found < p.target && p.empty >= s.research_max_empty_batches) await stopResearch(c, p, 'exhausted', `${p.empty} searches in a row found nobody new`);
    }
    if (p.found < p.target && !p.stopped) return { again: true };
  }
  const total = Number(await db().value('SELECT count(*) FROM leads WHERE campaign_id = $1', [c.campaign_id]));
  if (!total) throw Object.assign(new Error('Claude research found no leads that match the ICP. Widen the ICP (more roles, industries or company sizes) and retry.'), { retryable: false });
  await db().query(`UPDATE campaigns SET lead_count = $2, stage = 'verifying', updated_at = now() WHERE campaign_id = $1`, [c.campaign_id, total]);
  await snapshot(c.campaign_id, 'raw_leads');
  return {
    result: { leads: total, found: p.found, target: p.target, batches: p.batches, searches: p.searches, failedAttempts: p.failedAttempts || 0, dropped: p.dropped, stopped: p.stopped || null },
    onDone: () => jobs.enqueue({ campaignId: c.campaign_id, stage: 'verify', key: `${c.campaign_id}:verify` }),
  };
});

jobs.register('fetch:failed', async (job, err) => {
  await pauseCampaign(job.campaign_id, `Lead research failed: ${err.message}. Fix the cause (for example the Claude research key) and retry the job.`, null, true);
});

// ---------- Check emails for free (error case D: more than 30% risky -> check again once, then pause) ----------

const BATCH_VERIFY = 50;

jobs.register('verify', async (job) => {
  const c = await getCampaign(job.campaign_id);
  const p = job.payload;
  const checker = providers.emailChecker(c.provider_mode);
  const pending = await db().query(
    `SELECT lead_id, email, email_confidence FROM leads WHERE campaign_id = $1 AND email IS NOT NULL AND verification_status IS NULL ORDER BY added_at LIMIT ${BATCH_VERIFY}`,
    [c.campaign_id],
  );
  for (const l of pending) {
    const r = await checker.verify(l.email, { confidence: l.email_confidence });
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
    await audit.log({ campaignId: c.campaign_id, entityType: 'campaign', entityId: c.campaign_id, action: 'reverify', prompt: `Risky rate ${(riskyRate * 100).toFixed(1)}% > ${(s.risky_max_rate * 100).toFixed(0)}%`, response: `Checking ${counts.risky} risky addresses again once.` });
    return { again: true, delayMs: 500 };
  }
  await snapshot(c.campaign_id, 'verified_leads', `AND verification_status = 'valid'`);
  await setStage(c.campaign_id, 'writing');
  if (riskyRate > s.risky_max_rate) {
    await pauseCampaign(c.campaign_id, `${(riskyRate * 100).toFixed(0)}% of addresses are risky (guessed, role or unchecked; limit ${(s.risky_max_rate * 100).toFixed(0)}%), even after a second check. Review the list before continuing; only valid addresses will be used.`, null, true);
  }
  return {
    result: { ...counts, riskyRate: Number(riskyRate.toFixed(3)), reverified: Boolean(p.reverified) },
    onDone: () => jobs.enqueue({ campaignId: c.campaign_id, stage: 'copy', key: `${c.campaign_id}:copy` }),
  };
});

// ---------- Copy (batches of 25, then automatic start or human review) ----------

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
  const cur = await getCampaign(c.campaign_id);
  // a re-run after a crash must not move a campaign that already started back to review
  if (['launching', 'sending', 'completed'].includes(cur.stage)) return { result: { sequences: n, autoStarted: Boolean(c.auto_start) } };
  await setStage(c.campaign_id, 'review');
  if (c.auto_start && (await autoStart(c.campaign_id))) return { result: { sequences: n, autoStarted: true } };
  await notifier.notify({ level: 'info', kind: 'review_ready', campaignId: c.campaign_id, link: `/campaigns/${c.campaign_id}/sequences`, title: `${n} email sequences are ready for review`, body: `Campaign "${c.name}". Approve the copy, then start sending.`, dedupeKey: `review_ready:${c.campaign_id}` });
  return { result: { sequences: n, autoStarted: false } };
});

// Automatic start: every sequence that passed the guardrail is approved and sending starts, with no click. It does
// not start when the campaign was paused by a safety rule, when no email passed the guardrail, or when there are
// not enough free inboxes; the campaign then waits in review and the owner is told why.
async function autoStart(campaignId) {
  const c = await getCampaign(campaignId);
  const hold = async (why) => {
    await audit.log({ campaignId, entityType: 'campaign', entityId: campaignId, action: 'auto_start_held', prompt: 'Automatic start', response: why });
    await notifier.notify({ level: 'warning', kind: 'auto_start_held', campaignId, link: `/campaigns/${campaignId}/sequences`, title: `Campaign "${c.name}" did not start automatically`, body: why, dedupeKey: `auto_start_held:${campaignId}` });
    return false;
  };
  if (c.status === 'paused') return hold(`It was paused: ${c.paused_reason} Review it, resume, then press Start sending.`);
  const rows = await db().query(
    `UPDATE email_sequences s SET approved = true, approved_by = NULL, approved_at = now(), updated_at = now()
     FROM leads l WHERE l.lead_id = s.lead_id AND l.campaign_id = $1 AND s.grounded AND NOT s.approved RETURNING s.sequence_id`,
    [campaignId],
  );
  const approved = Number(await db().value('SELECT count(*) FROM email_sequences s JOIN leads l ON l.lead_id = s.lead_id WHERE l.campaign_id = $1 AND s.approved', [campaignId]));
  await audit.log({ campaignId, entityType: 'campaign', entityId: campaignId, action: 'copy_auto_approved', prompt: 'Automatic start: approve every sequence that passed the guardrail', response: `${rows.length} sequence(s) approved` });
  if (!approved) return hold('No email passed the grounding check, so nothing was approved. Review the sequences and approve them by hand.');
  try {
    await startSending(campaignId, null, { auto: true });
    return true;
  } catch (e) {
    if (e instanceof AppError) return hold(`${e.message} The ${approved} approved sequences are kept; press Start sending when ready.`);
    throw e;
  }
}

// ---------- Start sending: allocate inboxes, create the Instantly campaign, upload, activate ----------

async function startSending(campaignId, actorId, { auto = false } = {}) {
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
  await audit.log({ campaignId, entityType: 'campaign', entityId: campaignId, action: auto ? 'auto_start' : 'start_sending', prompt: auto ? 'Started automatically after copywriting' : 'Operator started sending', response: `${approved} approved sequences`, actorId });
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
