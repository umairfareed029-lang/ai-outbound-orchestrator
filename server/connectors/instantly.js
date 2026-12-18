'use strict';
// Instantly.ai connector (live), API v2 (checked December 2026).
// Campaign creation, chunked lead upload with personalisation variables, activation, pausing,
// replies from the Unibox and webhook registration.
const { request } = require('./http');

const toHtml = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br/>');

// Builds the Instantly campaign body. Every lead carries its own copy in custom variables,
// so one template ({{ai_subject}}, {{ai_body}}, {{ai_followup_N}}) serves all leads.
function campaignBody({ name, schedule, gaps, inboxes, dailyLimit }) {
  const days = {};
  for (let d = 0; d < 7; d++) days[String(d)] = (schedule.days || [1, 2, 3, 4, 5]).includes(d);
  const steps = [{ type: 'email', delay: gaps[0] || 0, variants: [{ subject: '{{ai_subject}}', body: '{{ai_body}}' }] }];
  gaps.forEach((g, i) => {
    steps.push({ type: 'email', delay: gaps[i + 1] || 0, variants: [{ subject: '', body: `{{ai_followup_${i + 1}}}` }] });
  });
  return {
    name,
    campaign_schedule: {
      schedules: [{ name: 'AI-OBO sending window', timing: { from: schedule.from || '09:00', to: schedule.to || '17:00' }, days, timezone: schedule.timezone || 'Europe/London' }],
    },
    sequences: [{ steps }],
    email_list: inboxes,
    daily_limit: dailyLimit,
    stop_on_reply: true,
    stop_on_auto_reply: false,
    text_only: false,
    link_tracking: false,
    open_tracking: false,
    insert_unsubscribe_header: true,
    allow_risky_contacts: false,
    prioritize_new_leads: false,
  };
}

function leadBody(lead, seq) {
  const vars = { ai_subject: seq.subject, ai_body: toHtml(seq.body) };
  (seq.followups || []).forEach((f, i) => { vars[`ai_followup_${i + 1}`] = toHtml(f); });
  return {
    email: lead.email,
    first_name: lead.first_name,
    last_name: lead.last_name,
    company_name: lead.company_name || undefined,
    job_title: lead.title || undefined,
    website: lead.company_website || undefined,
    personalization: seq.first_line,
    custom_variables: vars,
  };
}

function create({ apiKey, config = {} }) {
  const base = (config.baseUrl || 'https://api.instantly.ai/api/v2').replace(/\/$/, '');
  const headers = { Authorization: `Bearer ${apiKey}` };
  return {
    name: 'instantly',
    campaignBody,
    leadBody,
    async test() {
      await request('instantly', `${base}/campaigns?limit=1`, { headers });
      return { ok: true, detail: 'Connected to Instantly API v2.' };
    },
    async createCampaign(args) {
      const data = await request('instantly', `${base}/campaigns`, { method: 'POST', headers, body: campaignBody(args) });
      return { id: data.id };
    },
    // Uploads up to 1000 leads per call. skip_if_in_campaign keeps a retried upload from duplicating leads.
    async addLeads(campaignId, items) {
      const data = await request('instantly', `${base}/leads/add`, {
        method: 'POST',
        headers,
        body: { campaign_id: campaignId, skip_if_in_campaign: true, leads: items.map((x) => leadBody(x.lead, x.sequence)) },
        timeoutMs: 120000,
      });
      return { uploaded: data.leads_uploaded || 0, created: data.created_leads || [], skipped: (data.skipped_count || 0) + (data.duplicated_leads || 0), inBlocklist: data.in_blocklist || 0 };
    },
    async activate(campaignId) {
      await request('instantly', `${base}/campaigns/${encodeURIComponent(campaignId)}/activate`, { method: 'POST', headers, body: {} });
      return { ok: true };
    },
    async pause(campaignId) {
      await request('instantly', `${base}/campaigns/${encodeURIComponent(campaignId)}/pause`, { method: 'POST', headers, body: {} });
      return { ok: true };
    },
    async reply({ eaccount, replyToUuid, subject, text }) {
      const data = await request('instantly', `${base}/emails/reply`, {
        method: 'POST',
        headers,
        body: { eaccount, reply_to_uuid: replyToUuid, subject, body: { text, html: toHtml(text) } },
      });
      return { id: data.id };
    },
    async createWebhook({ url, token, campaignId }) {
      const data = await request('instantly', `${base}/webhooks`, {
        method: 'POST',
        headers,
        body: { name: 'AI Outbound Orchestrator', target_hook_url: url, delivery_type: 'http', event_type: 'all_events', campaign: campaignId || null, headers: { 'X-AIOBO-Token': token } },
      });
      return { id: data.id };
    },
  };
}

module.exports = { create, campaignBody, leadBody, toHtml };
