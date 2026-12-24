'use strict';
const { db } = require('../db');
const v = require('../utils/validate');
const { notFound, forbidden, conflict, badRequest } = require('../utils/errors');
const pipeline = require('../services/pipeline');
const metrics = require('../services/metrics');
const allocation = require('../services/allocation');
const audit = require('../services/audit');
const jobs = require('../services/jobQueue');
const clock = require('../services/clock');
const leadCsv = require('../services/leadCsv');
const icpAgent = require('../agents/icpAgent');
const guard = require('../agents/guardrail');
const { REGIONS } = require('../sandbox/world');
const { wordCount } = require('../utils/text');

const REGION_NAMES = Object.keys(REGIONS);

async function load(req, id = req.params.id) {
  v.uuid(id, 'campaign id');
  const c = await db().one('SELECT * FROM campaigns WHERE campaign_id = $1', [id]);
  if (!c) throw notFound('Campaign');
  if (req.user.role !== 'admin' && c.owner_id !== req.user.user_id) throw forbidden('This campaign belongs to another user.');
  return c;
}
exports.load = load;

function parseCampaignInput(body, partial = false) {
  const out = {};
  if (!partial || body.website_input !== undefined) out.website_input = v.url(body.website_input, 'Company website URL');
  if (!partial || body.region !== undefined) out.region = v.oneOf(body.region, 'Target region', REGION_NAMES);
  if (!partial || body.max_leads !== undefined) out.max_leads = v.int(body.max_leads, 'Max leads', { min: 1, max: 10000 });
  // leads always come from Claude research; the field is kept so older clients that send it still work
  if (!partial || body.lead_source !== undefined) out.lead_source = v.oneOf(body.lead_source ?? 'research', 'Lead source', ['research']);
  if (!partial || body.cadence !== undefined) out.cadence_config = { gaps: v.cadence(body.cadence) };
  if (!partial || body.days_to_send !== undefined) out.days_to_send = v.int(body.days_to_send ?? 10, 'Days to send', { min: 1, max: 90 });
  if (!partial || body.schedule !== undefined) out.schedule = v.schedule(body.schedule || { timezone: (REGIONS[body.region] || {}).tz });
  if (body.name !== undefined || !partial) {
    const fallback = out.website_input ? defaultName(out.website_input) : '';
    out.name = v.str(body.name || fallback, 'Campaign name', { required: true, max: 120 });
  }
  if (body.include_risky !== undefined) out.include_risky = Boolean(body.include_risky);
  if (body.auto_start !== undefined) out.auto_start = Boolean(body.auto_start);
  return out;
}

const EDITABLE_ICP = ['product', 'industry', 'buyer_roles', 'company_size_buckets', 'target_geographies', 'pain_points', 'messaging_angle'];
const icpKey = (x) => JSON.stringify(EDITABLE_ICP.map((k) => x[k] ?? null));

// Name used when the user leaves the campaign name empty: the website's domain, or for a local address
// (localhost or an IP, as with the demo websites) the last part of the path, e.g. "ledgerleaf".
function defaultName(url) {
  const u = new URL(url);
  const host = u.hostname.replace(/^www\./, '');
  const local = host === 'localhost' || /^[\d.]+$/.test(host) || host.includes(':');
  const last = u.pathname.split('/').filter(Boolean).pop();
  return local && last ? decodeURIComponent(last).replace(/\.html?$/, '') : host;
}

function parseIcp(icp, region) {
  if (!icp || typeof icp !== 'object') throw badRequest('ICP must be an object.');
  const n = icpAgent.normalize(icp, region);
  if (!n.buyer_roles.length) throw badRequest('Add at least one buyer role to the ICP.');
  if (!n.industry) throw badRequest('Add the target industry to the ICP.');
  if (n.pain_points.length < 1) throw badRequest('Add at least one pain point to the ICP.');
  return n;
}

exports.list = async (req, res) => {
  const own = req.user.role === 'admin' ? '' : 'WHERE c.owner_id = $1';
  const rows = await db().query(
    `SELECT c.campaign_id, c.name, c.website_input, c.region, c.status, c.stage, c.lead_count, c.max_leads, c.provider_mode, c.created_at, c.paused_reason,
            u.name AS owner_name,
            (SELECT count(*)::int FROM sends s WHERE s.campaign_id = c.campaign_id) AS sent,
            (SELECT count(*)::int FROM reply_events r WHERE r.campaign_id = c.campaign_id AND COALESCE(r.final_label, r.label) = 'interested') AS interested,
            (SELECT count(*)::int FROM reply_events r WHERE r.campaign_id = c.campaign_id AND r.review_status = 'pending') AS pending_review
     FROM campaigns c JOIN users u ON u.user_id = c.owner_id ${own} ORDER BY c.created_at DESC`,
    req.user.role === 'admin' ? [] : [req.user.user_id],
  );
  res.json({ campaigns: rows });
};

exports.create = async (req, res) => {
  const input = parseCampaignInput(req.body);
  const icp = req.body.icp_definition ? parseIcp(req.body.icp_definition, input.region) : null;
  const c = await db().one(
    `INSERT INTO campaigns(owner_id, name, website_input, region, max_leads, lead_source, cadence_config, days_to_send, schedule, icp_definition, icp_source, include_risky, auto_start)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9::jsonb,$10::jsonb,$11,$12,$13) RETURNING *`,
    [req.user.user_id, input.name, input.website_input, input.region, input.max_leads, input.lead_source, JSON.stringify(input.cadence_config), input.days_to_send,
      JSON.stringify(input.schedule), icp ? JSON.stringify(icp) : null, icp ? 'manual' : null, Boolean(input.include_risky), input.auto_start !== false],
  );
  await audit.log({ campaignId: c.campaign_id, entityType: 'campaign', entityId: c.campaign_id, action: 'created', prompt: JSON.stringify(req.body), response: 'Draft campaign created', actorId: req.user.user_id });
  res.status(201).json({ campaign: c });
};

exports.get = async (req, res) => {
  const c = await load(req);
  const owner = await db().one('SELECT name, email FROM users WHERE user_id = $1', [c.owner_id]);
  res.json({ campaign: { ...c, owner } });
};

exports.update = async (req, res) => {
  const c = await load(req);
  const draft = c.status === 'draft';
  // automatic start can still be switched off while leads are found and emails are written
  const allowedLater = ['name', 'schedule', 'days_to_send', ...(['sourcing', 'verifying', 'writing'].includes(c.stage) ? ['auto_start'] : [])];
  if (!draft) {
    const bad = Object.keys(req.body).filter((k) => !allowedLater.includes(k));
    if (bad.length) throw conflict(`After launch only the name${['setup', 'analyzed', 'sourcing', 'verifying', 'writing', 'review'].includes(c.stage) ? ', schedule and days to send' : ''} can change.`);
    if (!['setup', 'analyzed', 'sourcing', 'verifying', 'writing', 'review'].includes(c.stage) && (req.body.schedule || req.body.days_to_send)) throw conflict('The schedule cannot change once sending has started.');
  }
  const input = parseCampaignInput({ ...req.body, region: req.body.region ?? (req.body.schedule ? c.region : undefined) }, true);
  if (input.region === c.region && req.body.region === undefined) delete input.region;
  const sets = [];
  const vals = [c.campaign_id];
  const put = (col, val, json = false) => { vals.push(json ? JSON.stringify(val) : val); sets.push(`${col} = $${vals.length}${json ? '::jsonb' : ''}`); };
  for (const [k, val] of Object.entries(input)) put(k, val, ['cadence_config', 'schedule'].includes(k));
  if (draft && input.website_input && input.website_input !== c.website_input) { put('website_profile', null, true); put('stage', 'setup'); }
  if (req.body.icp_definition !== undefined) {
    if (!draft) throw conflict('The ICP can only change before launch.');
    const next = parseIcp(req.body.icp_definition, input.region || c.region);
    put('icp_definition', next, true);
    // the source records who wrote the ICP; it only changes when the user really edited it
    if (!c.icp_definition || !c.icp_source) put('icp_source', 'manual');
    else if (c.icp_source !== 'manual' && !c.icp_source.endsWith('+edited') && icpKey(icpAgent.normalize(c.icp_definition, input.region || c.region)) !== icpKey(next)) put('icp_source', `${c.icp_source}+edited`);
  }
  if (!sets.length) return res.json({ campaign: c });
  const out = await db().one(`UPDATE campaigns SET ${sets.join(', ')}, updated_at = now() WHERE campaign_id = $1 RETURNING *`, vals);
  await audit.log({ campaignId: c.campaign_id, entityType: 'campaign', entityId: c.campaign_id, action: 'updated', prompt: JSON.stringify(req.body).slice(0, 4000), response: 'Campaign updated', actorId: req.user.user_id });
  res.json({ campaign: out });
};

exports.remove = async (req, res) => {
  const c = await load(req);
  if (c.status === 'running' && ['launching', 'sending'].includes(c.stage)) throw conflict('Pause the campaign before deleting it.');
  await allocation.release(c.campaign_id);
  await db().query('DELETE FROM campaigns WHERE campaign_id = $1', [c.campaign_id]);
  await audit.log({ entityType: 'campaign', entityId: c.campaign_id, action: 'deleted', prompt: c.name, response: 'Campaign and its leads deleted', actorId: req.user.user_id });
  res.json({ ok: true });
};

exports.analyze = async (req, res) => {
  const c = await load(req);
  const out = await pipeline.analyze(c.campaign_id);
  res.json(out);
};

exports.icpTemplates = async (req, res) => {
  const region = REGION_NAMES.includes(req.query.region) ? req.query.region : 'United Kingdom';
  res.json({ templates: icpAgent.templates(region) });
};

exports.launch = async (req, res) => {
  const c = await load(req);
  res.json({ campaign: await pipeline.launch(c.campaign_id, req.user.user_id) });
};

exports.startSending = async (req, res) => {
  const c = await load(req);
  res.json(await pipeline.startSending(c.campaign_id, req.user.user_id));
};

exports.pause = async (req, res) => {
  const c = await load(req);
  if (c.status !== 'running') throw conflict('Only a running campaign can be paused.');
  const reason = v.str(req.body.reason || 'Paused by the operator.', 'Reason', { max: 500 });
  res.json({ campaign: await pipeline.pauseCampaign(c.campaign_id, reason, req.user.user_id) });
};

exports.resume = async (req, res) => {
  const c = await load(req);
  res.json({ campaign: await pipeline.resumeCampaign(c.campaign_id, req.user.user_id) });
};

exports.metrics = async (req, res) => {
  const c = await load(req);
  res.json(await metrics.campaign(c));
};

exports.dashboard = async (req, res) => {
  const c = await load(req);
  res.json({ campaign: c, ...(await metrics.dashboard(c)) });
};

exports.allocation = async (req, res) => {
  const c = await load(req);
  const approved = Number(await db().value('SELECT count(*) FROM email_sequences s JOIN leads l ON l.lead_id = s.lead_id WHERE l.campaign_id = $1 AND s.approved', [c.campaign_id]));
  res.json({ plan: await allocation.plan(c, approved, await clock.now(c.provider_mode)) });
};

// ---------- leads ----------

const LEAD_STATUSES = ['pending', 'uploaded', 'sent', 'replied', 'bounced', 'unsubscribed'];

async function leadQuery(req, campaignIds) {
  const where = ['l.campaign_id = ANY($1::uuid[])'];
  const vals = [campaignIds];
  if (req.query.status) { vals.push(v.oneOf(req.query.status, 'Status', LEAD_STATUSES)); where.push(`l.status = $${vals.length}`); }
  if (req.query.verification) {
    if (req.query.verification === 'unverified') where.push('l.verification_status IS NULL');
    else { vals.push(v.oneOf(req.query.verification, 'Verification', ['valid', 'risky', 'invalid'])); where.push(`l.verification_status = $${vals.length}`); }
  }
  if (req.query.label) { vals.push(req.query.label); where.push(`l.reply_label = $${vals.length}`); }
  if (req.query.q) {
    vals.push(`%${String(req.query.q).slice(0, 100).replace(/[%_]/g, '\\$&')}%`);
    where.push(`(l.first_name || ' ' || l.last_name ILIKE $${vals.length} OR l.company_name ILIKE $${vals.length} OR l.email ILIKE $${vals.length} OR l.title ILIKE $${vals.length})`);
  }
  const page = v.int(req.query.page, 'Page', { min: 1, max: 100000, required: false, fallback: 1 });
  const size = v.int(req.query.page_size, 'Page size', { min: 1, max: 200, required: false, fallback: 50 });
  const total = Number(await db().value(`SELECT count(*) FROM leads l WHERE ${where.join(' AND ')}`, vals));
  const rows = await db().query(
    `SELECT l.lead_id, l.campaign_id, c.name AS campaign_name, l.first_name, l.last_name, l.title, l.company_name, l.email, l.verification_status, l.verification_result,
            l.status, l.reply_label, l.source, l.country, l.city, l.company_size_bucket, l.current_step, l.added_at, s.approved, s.grounded
     FROM leads l JOIN campaigns c ON c.campaign_id = l.campaign_id LEFT JOIN email_sequences s ON s.lead_id = l.lead_id
     WHERE ${where.join(' AND ')} ORDER BY l.added_at, l.lead_id LIMIT ${size} OFFSET ${(page - 1) * size}`,
    vals,
  );
  return { leads: rows, total, page, page_size: size };
}

exports.leads = async (req, res) => {
  const c = await load(req);
  res.json(await leadQuery(req, [c.campaign_id]));
};

exports.allLeads = async (req, res) => {
  const ids = (await db().query(req.user.role === 'admin' ? 'SELECT campaign_id FROM campaigns' : 'SELECT campaign_id FROM campaigns WHERE owner_id = $1', req.user.role === 'admin' ? [] : [req.user.user_id])).map((r) => r.campaign_id);
  if (req.query.campaign_id) {
    v.uuid(req.query.campaign_id, 'campaign id');
    if (!ids.includes(req.query.campaign_id)) throw forbidden();
    return res.json(await leadQuery(req, [req.query.campaign_id]));
  }
  res.json(await leadQuery(req, ids));
};

exports.lead = async (req, res) => {
  v.uuid(req.params.leadId, 'lead id');
  const lead = await db().one('SELECT * FROM leads WHERE lead_id = $1', [req.params.leadId]);
  if (!lead) throw notFound('Lead');
  await load(req, lead.campaign_id);
  const sequence = await db().one('SELECT * FROM email_sequences WHERE lead_id = $1', [lead.lead_id]);
  const sends = await db().query('SELECT s.*, i.email_address AS inbox FROM sends s LEFT JOIN inboxes i ON i.inbox_id = s.inbox_id WHERE s.lead_id = $1 ORDER BY step', [lead.lead_id]);
  const replies = await db().query('SELECT * FROM reply_events WHERE lead_id = $1 ORDER BY received_at', [lead.lead_id]);
  const touch = await db().one('SELECT * FROM linkedin_touches WHERE lead_id = $1', [lead.lead_id]);
  res.json({ lead, sequence, sends, replies, linkedin: touch });
};

exports.exportLeads = async (req, res) => {
  const c = await load(req);
  const rows = await db().query('SELECT l.*, row_to_json(s.*) AS sequence FROM leads l LEFT JOIN email_sequences s ON s.lead_id = l.lead_id WHERE l.campaign_id = $1 ORDER BY l.added_at', [c.campaign_id]);
  await audit.log({ campaignId: c.campaign_id, entityType: 'campaign', entityId: c.campaign_id, action: 'export_csv', prompt: 'Lead CSV export', response: `${rows.length} rows`, actorId: req.user.user_id });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="leads-${c.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}.csv"`);
  res.send(leadCsv.exportCsv(rows));
};

exports.importLeads = async (req, res) => {
  const c = await load(req);
  if (c.status !== 'draft') throw conflict('Leads can only be imported before the campaign is launched.');
  if (!req.file) throw badRequest('Choose a CSV file to upload.');
  const { leads, errors } = leadCsv.importCsv(req.file.buffer.toString('utf8'), c.max_leads);
  const r = await pipeline.insertLeads(c, leads);
  const total = Number(await db().value('SELECT count(*) FROM leads WHERE campaign_id = $1', [c.campaign_id]));
  await db().query('UPDATE campaigns SET lead_count = $2 WHERE campaign_id = $1', [c.campaign_id, total]);
  await audit.log({ campaignId: c.campaign_id, entityType: 'campaign', entityId: c.campaign_id, action: 'import_csv', prompt: `${req.file.originalname} (${req.file.size} bytes)`, response: JSON.stringify({ ...r, rowErrors: errors.length }), actorId: req.user.user_id });
  res.json({ ...r, errors: errors.slice(0, 50), errorCount: errors.length, total });
};

// ---------- sequences ----------

exports.sequences = async (req, res) => {
  const c = await load(req);
  const where = ['l.campaign_id = $1'];
  if (req.query.approved === 'true') where.push('s.approved');
  if (req.query.approved === 'false') where.push('NOT s.approved');
  if (req.query.grounded === 'false') where.push('NOT s.grounded');
  const page = v.int(req.query.page, 'Page', { min: 1, max: 100000, required: false, fallback: 1 });
  const size = v.int(req.query.page_size, 'Page size', { min: 1, max: 100, required: false, fallback: 20 });
  const total = Number(await db().value(`SELECT count(*) FROM email_sequences s JOIN leads l ON l.lead_id = s.lead_id WHERE ${where.join(' AND ')}`, [c.campaign_id]));
  const rows = await db().query(
    `SELECT s.*, l.first_name, l.last_name, l.title, l.company_name, l.email, l.research, l.verification_status
     FROM email_sequences s JOIN leads l ON l.lead_id = s.lead_id WHERE ${where.join(' AND ')}
     ORDER BY l.added_at, l.lead_id LIMIT ${size} OFFSET ${(page - 1) * size}`,
    [c.campaign_id],
  );
  const counts = await db().one(`SELECT count(*)::int AS total, count(*) FILTER (WHERE s.approved)::int AS approved, count(*) FILTER (WHERE s.grounded)::int AS grounded, count(*) FILTER (WHERE s.grounded AND NOT s.approved)::int AS grounded_unapproved FROM email_sequences s JOIN leads l ON l.lead_id = s.lead_id WHERE l.campaign_id = $1`, [c.campaign_id]);
  res.json({ sequences: rows, total, page, page_size: size, counts, editable: c.stage === 'review' });
};

async function loadSequence(req) {
  v.uuid(req.params.seqId, 'sequence id');
  const s = await db().one('SELECT s.*, l.campaign_id, l.research, l.lead_id, l.company_name, l.country, l.industry FROM email_sequences s JOIN leads l ON l.lead_id = s.lead_id WHERE s.sequence_id = $1', [req.params.seqId]);
  if (!s) throw notFound('Sequence');
  const c = await load(req, s.campaign_id);
  return { s, c };
}

exports.updateSequence = async (req, res) => {
  const { s, c } = await loadSequence(req);
  if (c.stage !== 'review') throw conflict('Copy can only be edited while the campaign is in review.');
  const subject = req.body.subject === undefined ? s.subject : v.str(req.body.subject, 'Subject', { required: true, max: 150 });
  const firstLine = req.body.first_line === undefined ? s.first_line : v.str(req.body.first_line, 'First line', { required: true, max: 400 });
  const body = req.body.body === undefined ? s.body : v.str(req.body.body, 'Body', { required: true, max: 5000 });
  let followups = s.followups;
  if (req.body.followups !== undefined) {
    if (!Array.isArray(req.body.followups) || req.body.followups.length !== (s.followups || []).length) throw badRequest(`Keep exactly ${(s.followups || []).length} follow-ups.`);
    followups = req.body.followups.map((f, i) => v.str(f, `Follow-up ${i + 1}`, { required: true, max: 2000 }));
  }
  const check = guard.checkFirstLine(firstLine, s.research || []);
  const warnings = [];
  const sw = wordCount(subject); if (sw < 4 || sw > 7) warnings.push(`Subject has ${sw} words (recommended 4-7).`);
  const bw = wordCount(body); if (bw < 120 || bw > 160) warnings.push(`Body has ${bw} words (recommended 120-160).`);
  if (!check.ok) warnings.push(`First line is not grounded in a source fact: ${check.reasons.join(', ')}.`);
  const claims = guard.unsupportedClaims([subject, body, ...(followups || [])].join('\n'), [...(s.research || []).map((r) => r.text), (c.website_profile || {}).text || '']);
  if (claims.length) warnings.push(`Possible unsupported claims: ${claims.join(', ')}.`);
  const approved = req.body.approved === undefined ? false : Boolean(req.body.approved);
  const out = await db().one(
    `UPDATE email_sequences SET subject = $2, first_line = $3, body = $4, followups = $5::jsonb, grounded = $6, checks = $7::jsonb, edited = true,
       approved = $8, approved_by = CASE WHEN $8 THEN $9::uuid ELSE NULL END, approved_at = CASE WHEN $8 THEN now() ELSE NULL END, updated_at = now()
     WHERE sequence_id = $1 RETURNING *`,
    [s.sequence_id, subject, firstLine, body, JSON.stringify(followups), check.ok, JSON.stringify({ first_line: check, words: bw, warnings }), approved, req.user.user_id],
  );
  await audit.log({ campaignId: c.campaign_id, entityType: 'lead', entityId: s.lead_id, action: 'copy_edited', prompt: `Before:\n${s.subject}\n${s.body}`, response: `After:\n${subject}\n${body}\nWarnings: ${warnings.join(' ') || 'none'}`, actorId: req.user.user_id });
  res.json({ sequence: out, warnings });
};

exports.approve = async (req, res) => {
  const c = await load(req);
  if (c.stage !== 'review') throw conflict('Sequences can only be approved while the campaign is in review.');
  const approved = req.body.approved === undefined ? true : Boolean(req.body.approved);
  let rows;
  if (Array.isArray(req.body.ids) && req.body.ids.length) {
    req.body.ids.forEach((id) => v.uuid(id, 'sequence id'));
    rows = await db().query(
      `UPDATE email_sequences s SET approved = $3, approved_by = CASE WHEN $3 THEN $4::uuid ELSE NULL END, approved_at = CASE WHEN $3 THEN now() ELSE NULL END, updated_at = now()
       FROM leads l WHERE l.lead_id = s.lead_id AND l.campaign_id = $1 AND s.sequence_id = ANY($2::uuid[]) RETURNING s.sequence_id`,
      [c.campaign_id, req.body.ids, approved, req.user.user_id],
    );
  } else if (req.body.all_grounded || req.body.all) {
    rows = await db().query(
      `UPDATE email_sequences s SET approved = $2, approved_by = CASE WHEN $2 THEN $3::uuid ELSE NULL END, approved_at = CASE WHEN $2 THEN now() ELSE NULL END, updated_at = now()
       FROM leads l WHERE l.lead_id = s.lead_id AND l.campaign_id = $1 ${req.body.all ? '' : 'AND s.grounded'} RETURNING s.sequence_id`,
      [c.campaign_id, approved, req.user.user_id],
    );
  } else throw badRequest('Choose the sequences to approve.');
  await audit.log({ campaignId: c.campaign_id, entityType: 'campaign', entityId: c.campaign_id, action: approved ? 'copy_approved' : 'copy_unapproved', prompt: req.body.all_grounded ? 'All grounded sequences' : req.body.all ? 'All sequences' : `${rows.length} selected`, response: `${rows.length} sequence(s) ${approved ? 'approved' : 'unapproved'}`, actorId: req.user.user_id });
  res.json({ updated: rows.length });
};

// ---------- jobs and audit ----------

exports.jobs = async (req, res) => {
  const c = await load(req);
  res.json({ jobs: await db().query('SELECT * FROM jobs WHERE campaign_id = $1 ORDER BY created_at', [c.campaign_id]) });
};

exports.retryJob = async (req, res) => {
  v.uuid(req.params.jobId, 'job id');
  const job = await db().one('SELECT * FROM jobs WHERE job_id = $1', [req.params.jobId]);
  if (!job) throw notFound('Job');
  const c = await load(req, job.campaign_id);
  if (['scrape', 'icp'].includes(job.stage)) throw conflict('Use "Analyze website" to run the analysis again.');
  const out = await jobs.retry(job.job_id);
  if (!out) throw conflict('Only a failed job can be retried.');
  if (c.status === 'paused') await pipeline.resumeCampaign(c.campaign_id, req.user.user_id);
  await audit.log({ campaignId: c.campaign_id, entityType: 'job', entityId: job.job_id, action: 'job_retry', prompt: `${job.stage}: ${job.last_error}`, response: 'Queued again', actorId: req.user.user_id });
  res.json({ job: out });
};

exports.audit = async (req, res) => {
  const c = await load(req);
  const page = v.int(req.query.page, 'Page', { min: 1, max: 100000, required: false, fallback: 1 });
  const where = ['campaign_id = $1'];
  const vals = [c.campaign_id];
  if (req.query.action) { vals.push(String(req.query.action)); where.push(`action = $${vals.length}`); }
  const total = Number(await db().value(`SELECT count(*) FROM audit_logs WHERE ${where.join(' AND ')}`, vals));
  const rows = await db().query(`SELECT a.*, u.name AS actor_name FROM audit_logs a LEFT JOIN users u ON u.user_id = a.actor_id WHERE ${where.map((w) => `a.${w}`).join(' AND ')} ORDER BY a.created_at DESC, a.log_id LIMIT 50 OFFSET ${(page - 1) * 50}`, vals);
  const actions = (await db().query('SELECT DISTINCT action FROM audit_logs WHERE campaign_id = $1 ORDER BY action', [c.campaign_id])).map((r) => r.action);
  res.json({ entries: rows, total, page, page_size: 50, actions });
};

exports.REGION_NAMES = REGION_NAMES;
