'use strict';
// Reply agent: classifies inbound replies and drafts a suggested response for human review.
const llm = require('./llm');
const rules = require('./builtin/replyRules');
const { stripQuoted } = require('../utils/text');
const { REGIONS } = require('../sandbox/world');

const LABELS = ['interested', 'not_interested', 'ooo', 'spam', 'follow_up_required'];

function validate(o) {
  if (!o || !LABELS.includes(o.label)) return `label must be one of ${LABELS.join(', ')}`;
  const c = Number(o.confidence);
  if (!(c >= 0 && c <= 1)) return 'confidence must be a number from 0 to 1';
  return null;
}

async function classify(text) {
  if (await llm.enabled()) {
    const system = llm.prompt('classify.v1');
    const user = `REPLY:\n${stripQuoted(text).slice(0, 4000)}`;
    try {
      const res = await llm.json({ system, user, validate, temperature: 0 });
      return {
        label: res.data.label, confidence: Number(Number(res.data.confidence).toFixed(2)), unsubscribe: Boolean(res.data.unsubscribe),
        complaint: Boolean(res.data.complaint), reason: String(res.data.reason || '').slice(0, 300), classifier: 'llm', model: res.model, prompt: `${system}\n\n${user}`, raw: res.raw,
      };
    } catch (e) {
      const r = rules.classify(text);
      return { ...r, classifier: 'builtin', model: 'builtin-reply-v1', prompt: `LLM failed (${e.message}); built-in rules used.`, raw: JSON.stringify(r) };
    }
  }
  const r = rules.classify(text);
  return { ...r, classifier: 'builtin', model: 'builtin-reply-v1', prompt: `Built-in reply rules v1:\n${stripQuoted(text)}`, raw: JSON.stringify({ label: r.label, confidence: r.confidence, unsubscribe: r.unsubscribe, complaint: r.complaint, reason: r.reason }) };
}

function timeZoneFor(country) {
  const hit = Object.values(REGIONS).find((r) => r.country === country);
  if (hit) return hit.tz;
  const map = { Ireland: 'Europe/Dublin', Netherlands: 'Europe/Amsterdam', Portugal: 'Europe/Lisbon', Denmark: 'Europe/Copenhagen', Spain: 'Europe/Madrid', Poland: 'Europe/Warsaw', France: 'Europe/Paris', India: 'Asia/Kolkata' };
  return map[country] || 'Europe/London';
}

// Two concrete call slots on the next two working days, in the prospect's time zone.
function slots(country, from = new Date()) {
  const tz = timeZoneFor(country);
  const days = [];
  const d = new Date(from.getTime());
  while (days.length < 2) {
    d.setUTCDate(d.getUTCDate() + 1);
    const wd = new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short' }).format(d);
    if (wd !== 'Sat' && wd !== 'Sun') days.push(new Date(d.getTime()));
  }
  const fmt = (date) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long' }).format(date);
  const zone = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' }).formatToParts(days[0]).find((p) => p.type === 'timeZoneName').value;
  return { text: `${fmt(days[0])} at 11:00 or ${fmt(days[1])} at 15:00 (${zone})`, tz };
}

function builtinSuggestion(label, lead, sender, now) {
  const first = lead.first_name || 'there';
  switch (label) {
    case 'interested':
      return `Hi ${first},\n\nThanks for getting back to me, glad this is relevant. Would ${slots(lead.country, now).text} work for a 15-minute call? If neither suits, send me a time that does and I will make it work.\n\nBest,\n${sender}`;
    case 'follow_up_required':
      return `Hi ${first},\n\nThanks for the reply, that makes sense. I will follow up at the time you suggested. If someone else is better placed to look at this, I would appreciate an introduction.\n\nBest,\n${sender}`;
    case 'not_interested':
      return `Hi ${first},\n\nUnderstood, thanks for letting me know. I will not follow up further.\n\nBest,\n${sender}`;
    case 'ooo':
      return `Hi ${first},\n\nNo rush at all. I will check back after you return.\n\nBest,\n${sender}`;
    default:
      return '';
  }
}

async function suggestReply({ label, lead, replyText, sender, now }) {
  if (label === 'spam' || label === 'unknown') return '';
  if (await llm.enabled() && ['interested', 'follow_up_required'].includes(label)) {
    const system = llm.fill(llm.prompt('reply.v1'), { sender, slots: slots(lead.country, now).text });
    const user = `Prospect: ${lead.first_name} ${lead.last_name}, ${lead.title || ''} at ${lead.company_name || ''}\nTheir reply (label ${label}):\n${stripQuoted(replyText).slice(0, 3000)}`;
    try {
      const res = await llm.json({ system, user, validate: (o) => (o && typeof o.reply === 'string' && o.reply.trim().length > 10 ? null : 'reply is missing'), temperature: 0.4 });
      return res.data.reply.trim();
    } catch { /* fall back to the template */ }
  }
  return builtinSuggestion(label, lead, sender, now);
}

module.exports = { classify, suggestReply, slots, timeZoneFor, LABELS };
