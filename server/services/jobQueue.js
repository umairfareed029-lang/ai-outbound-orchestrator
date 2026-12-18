'use strict';
// Durable job queue on the jobs table (SDD 2.2.3). Each pipeline stage is a job with an idempotency
// key, a retry counter and exponential backoff, so a crash or a provider outage never duplicates work.
const { db } = require('../db');
const config = require('../config');
const notifier = require('./notifier');
const settings = require('./settings');

const handlers = {};
let timer = null;
let busy = false;
let stopping = false;
const listeners = new Set();

function register(stage, handler) { handlers[stage] = handler; }

async function enqueue({ campaignId, stage, key, payload = {}, delayMs = 0, maxRetries = 5 }, tx) {
  const q = tx || db();
  const rows = await q.query(
    `INSERT INTO jobs(campaign_id, stage, idempotency_key, payload, max_retries, next_run_at)
     VALUES ($1,$2,$3,$4::jsonb,$5, now() + ($6::int * interval '1 millisecond'))
     ON CONFLICT (idempotency_key) DO NOTHING RETURNING *`,
    [campaignId, stage, key, JSON.stringify(payload), maxRetries, Math.max(0, Math.round(delayMs))],
  );
  return rows[0] || q.one('SELECT * FROM jobs WHERE idempotency_key = $1', [key]);
}

function backoffMs(retry, err) {
  if (err && err.retryAfterMs) return Math.min(err.retryAfterMs, 15 * 60000);
  const base = Number(process.env.JOB_BACKOFF_BASE_MS || 2000);
  return Math.min(base * 2 ** retry, 10 * 60000) + Math.floor(Math.random() * 250);
}

function isRetryable(err) {
  if (err && err.status && err.status >= 400 && err.status < 500 && err.status !== 429 && err.code !== 'network') return Boolean(err.retryable);
  return err && err.retryable !== false;
}

// Runs one job. A handler returns { result } when finished, or { again: true, delayMs } to be called
// again later (used for batching and for polling slow external jobs).
async function run(job) {
  const handler = handlers[job.stage];
  await db().query(`UPDATE jobs SET status='running', started_at = COALESCE(started_at, now()), updated_at = now() WHERE job_id = $1`, [job.job_id]);
  try {
    const out = (await handler(job)) || {};
    if (out.again) {
      await db().query(
        `UPDATE jobs SET status='queued', payload = $2::jsonb, external_job_id = COALESCE($3, external_job_id), last_error = NULL,
         next_run_at = now() + ($4::int * interval '1 millisecond'), updated_at = now() WHERE job_id = $1`,
        [job.job_id, JSON.stringify(job.payload || {}), job.external_job_id || null, Math.round(out.delayMs || 0)],
      );
    } else {
      await db().query(
        `UPDATE jobs SET status='done', payload = $2::jsonb, result = $3::jsonb, external_job_id = COALESCE($4, external_job_id), last_error = NULL,
         finished_at = now(), updated_at = now() WHERE job_id = $1`,
        [job.job_id, JSON.stringify(job.payload || {}), JSON.stringify(out.result || {}), job.external_job_id || null],
      );
      if (out.onDone) await out.onDone();
    }
  } catch (err) {
    const retry = job.retry_count;
    const message = String(err && err.message ? err.message : err).slice(0, 1000);
    if (isRetryable(err) && retry < job.max_retries) {
      await db().query(
        `UPDATE jobs SET status='queued', retry_count = retry_count + 1, last_error = $2, payload = $3::jsonb,
         next_run_at = now() + ($4::int * interval '1 millisecond'), updated_at = now() WHERE job_id = $1`,
        [job.job_id, message, JSON.stringify(job.payload || {}), backoffMs(retry, err)],
      );
    } else {
      await db().query(
        `UPDATE jobs SET status='failed', last_error = $2, payload = $3::jsonb, finished_at = now(), updated_at = now() WHERE job_id = $1`,
        [job.job_id, message, JSON.stringify(job.payload || {})],
      );
      const onFail = handlers[`${job.stage}:failed`];
      if (onFail) await onFail(job, err).catch(() => {});
      if (!job.silent) await notifier.notify({
        level: 'warning', kind: 'job_failed', campaignId: job.campaign_id, link: `/campaigns/${job.campaign_id}/jobs`,
        title: `Pipeline step "${job.stage}" failed`, body: `${message}\nIt was tried ${retry + 1} time(s). You can retry it from the Jobs tab.`, dedupeKey: `job_failed:${job.job_id}:${retry}`,
      });
    }
  }
  for (const l of listeners) l(job);
}

async function tick() {
  if (busy || stopping) return;
  busy = true;
  try {
    for (let i = 0; i < 20 && !stopping; i++) {
      const job = await db().one(
        `SELECT j.* FROM jobs j JOIN campaigns c ON c.campaign_id = j.campaign_id
         WHERE j.status = 'queued' AND j.next_run_at <= now() AND (c.status <> 'paused' OR j.stage IN ('scrape','icp'))
         ORDER BY j.next_run_at LIMIT 1`,
      );
      if (!job) break;
      await run(job);
    }
  } catch (e) {
    if (!config.quiet) console.error('[jobs]', e.message);
  } finally {
    busy = false;
  }
}

// Jobs left "running" by a crash are safe to run again because every stage is idempotent.
async function recover() {
  await db().query(`UPDATE jobs SET status='queued', updated_at = now() WHERE status = 'running'`);
}

async function checkStuck() {
  const hours = await settings.get('job_stuck_hours');
  const stuck = await db().query(
    `SELECT job_id, campaign_id, stage, created_at FROM jobs WHERE status IN ('queued','running') AND created_at < now() - ($1::int * interval '1 hour')`,
    [hours],
  );
  for (const j of stuck) {
    await notifier.notify({
      level: 'warning', kind: 'job_stuck', campaignId: j.campaign_id, link: `/campaigns/${j.campaign_id}/jobs`,
      title: `Pipeline step "${j.stage}" has not finished after ${hours} hours`, body: 'Check the Jobs tab for the last error.', dedupeKey: `job_stuck:${j.job_id}`,
    });
  }
  return stuck.length;
}

// Retry a failed job from the console.
async function retry(jobId) {
  const rows = await db().query(
    `UPDATE jobs SET status='queued', retry_count = 0, next_run_at = now(), finished_at = NULL, updated_at = now()
     WHERE job_id = $1 AND status = 'failed' RETURNING *`,
    [jobId],
  );
  return rows[0] || null;
}

function start() {
  stopping = false;
  if (!timer) timer = setInterval(tick, config.jobPollMs);
}

async function stop() {
  stopping = true;
  if (timer) clearInterval(timer);
  timer = null;
  while (busy) await new Promise((r) => setTimeout(r, 20));
}

// Runs queued work until nothing is due (used by tests, scripts and the demo seeder).
async function drain({ timeoutMs = 60000, until } = {}) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    await tick();
    if (until && (await until())) return true;
    const next = await db().one(
      `SELECT min(j.next_run_at) AS at FROM jobs j JOIN campaigns c ON c.campaign_id = j.campaign_id
       WHERE j.status IN ('queued','running') AND (c.status <> 'paused' OR j.stage IN ('scrape','icp'))`,
    );
    if (!next || !next.at) return true;
    await new Promise((r) => setTimeout(r, Math.min(250, Math.max(10, new Date(next.at) - Date.now()))));
  }
  return false;
}

module.exports = { register, enqueue, run, tick, start, stop, recover, retry, drain, checkStuck, backoffMs, isRetryable, onRun: (fn) => listeners.add(fn) };
