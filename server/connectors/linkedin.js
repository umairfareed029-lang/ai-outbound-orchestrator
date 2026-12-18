'use strict';
// LinkedIn touch connector (live). LinkedIn offers no public API for connection requests, so the
// request is handed to the operator's own automation tool (for example HeyReach, Make or n8n) via a webhook.
const { request } = require('./http');

function create({ apiKey: webhookUrl }) {
  return {
    name: 'linkedin',
    async test() {
      await request('linkedin', webhookUrl, { method: 'POST', body: { test: true, source: 'ai-outbound-orchestrator' }, raw: true });
      return { ok: true, detail: 'Webhook accepted a test payload.' };
    },
    async sendConnection({ touchId, lead, note, campaignName }) {
      await request('linkedin', webhookUrl, {
        method: 'POST',
        raw: true,
        body: {
          action: 'connection_request',
          idempotency_key: touchId,
          campaign: campaignName,
          note,
          lead: { first_name: lead.first_name, last_name: lead.last_name, title: lead.title, company: lead.company_name, linkedin_url: lead.person_linkedin, email: lead.email },
        },
      });
      return { ok: true };
    },
  };
}

module.exports = { create };
