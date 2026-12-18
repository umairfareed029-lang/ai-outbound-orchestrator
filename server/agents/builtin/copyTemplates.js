'use strict';
// Built-in copywriter: deterministic templates that follow the engine document's email recipe
// (subject 4-7 words, grounded first line, 2-line value proposition, 1-line social proof, one CTA,
// 120-160 words) and generate 2-4 follow-ups.
const { wordCount, lowerFirst } = require('../../utils/text');
const { unit } = require('../../utils/rng');

const SUBJECTS = {
  support_software: ['Ticket backlog at {C}', 'Faster first replies at {C}', 'Support workload at {C}'],
  logistics_software: ['Route planning at {C}', 'Fleet costs at {C}', 'Delivery windows at {C}'],
  lead_generation_agency: ['Sales meetings for {C}', 'Outbound pipeline for {C}', 'New business at {C}'],
  hr_software: ['Hiring speed at {C}', 'Recruiting workload at {C}'],
  accounting_software: ['Bookkeeping time at {C}', 'Getting paid faster, {C}'],
  cybersecurity: ['Threat monitoring at {C}', 'Phishing risk at {C}'],
  ecommerce_tools: ['Repeat customers at {C}', 'Retention idea for {C}'],
  marketing_agency: ['Ad performance at {C}', 'Creative testing for {C}'],
  edtech: ['Learner progress at {C}', 'Course delivery at {C}'],
  construction_software: ['Site information at {C}', 'Project delays at {C}'],
  generic: ['Quick question for {C}', 'An idea for {C}'],
};

const FIRST_LINE = ['I saw that {clause}.', 'Noticed on your website that {clause}.', 'I read that {clause}, which caught my eye.'];

const FOLLOWUPS = [
  'Hi {first}, just following up on my last note. Many teams tell me that {pain}. If that sounds familiar at {C}, would a short call next week be useful? If not, is there someone else I should speak with?',
  'Hi {first}, one more thought. {angle} Happy to share a two-minute overview by email if that is easier than a call.',
  'Hi {first}, I do not want to crowd your inbox. If this is not a priority for {C} right now, just let me know and I will close the loop.',
  'Hi {first}, last note from me. If the timing is better later in the year, reply "later" and I will check back then. Thanks for reading.',
];

// Lower-cases the first word only when it is an ordinary word, so company names keep their capitals.
const COMMON_START = /^(The|A|An|Our|We|This|It|Its|Today|More|Over|Every|Each|Their|They|Now|Since|Last|Recently)\b/;
function lowerCommonStart(s) {
  return COMMON_START.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s;
}

function shortCompany(c) {
  const w = String(c || 'your team').split(/\s+/);
  return w.length > 3 ? w.slice(0, 3).join(' ') : w.join(' ');
}

function subject(category, company, seed) {
  const list = SUBJECTS[category] || SUBJECTS.generic;
  const start = Math.floor(unit(`subj:${seed}`) * list.length);
  for (let i = 0; i < list.length; i++) {
    const s = list[(start + i) % list.length].replace('{C}', shortCompany(company));
    const n = wordCount(s);
    if (n >= 4 && n <= 7) return s;
  }
  return `Quick question about ${shortCompany(company)}`;
}

function plural(title) {
  const t = String(title || '').trim();
  const m = t.match(/^(Head|VP|Director|Chief .*? Officer) of (.+)$/i);
  if (m) return `${m[1].toLowerCase().startsWith('vp') ? 'VPs' : `${m[1].toLowerCase()}s`} of ${m[2].toLowerCase()}`;
  if (/^[A-Z]{2,5}$/.test(t)) return `${t}s`;
  const words = t.split(/\s+/);
  const last = words.pop() || 'leader';
  const pl = /(s|sh|ch|x)$/i.test(last) ? `${last}es` : /[^aeiou]y$/i.test(last) ? `${last.slice(0, -1)}ies` : `${last}s`;
  return [...words, pl].map((w) => (/^[A-Z]{2,}$/.test(w) ? w : w.toLowerCase())).join(' ');
}

// Turns a source snippet into a candidate first line of at most 28 words.
function firstLineFrom(snippet, seed) {
  let clause = String(snippet).trim().replace(/[.!?]+$/, '');
  let words = clause.split(/\s+/);
  if (words.length > 22) {
    const cut = clause.slice(0, clause.split(/\s+/).slice(0, 22).join(' ').length);
    const at = Math.max(cut.lastIndexOf(', '), cut.lastIndexOf(' and '));
    clause = at > 30 ? cut.slice(0, at) : cut;
    words = clause.split(/\s+/);
  }
  const tpl = FIRST_LINE[Math.floor(unit(`fl:${seed}`) * FIRST_LINE.length)];
  return tpl.replace('{clause}', lowerCommonStart(clause));
}

function proofLine(name, proof) {
  if (!proof) return { text: 'I can share a short example of how this works for a team like yours.', grounded: false };
  const p = proof.trim().replace(/\.$/, '');
  if (/^(trusted|used|loved|relied on) by/i.test(p)) return { text: `${name} is ${lowerFirst(p)}.`, grounded: true };
  return { text: `A quick proof point: ${lowerCommonStart(p.replace(/^(More|Over)\b/, (w) => w.toLowerCase()))}.`, grounded: true };
}

function compose({ lead, firstLine, icp, productName, proof, sender, followupCount, seed }) {
  const first = lead.first_name || 'there';
  const C = lead.company_name || 'your team';
  const roles = plural((icp.buyer_roles && icp.buyer_roles[0]) || lead.title || 'leaders');
  const pains = (icp.pain_points || []).map((p) => String(p).trim().replace(/\.$/, ''));
  const angle = (icp.messaging_angle || `${productName} could help.`).trim().replace(/([^.!?])$/, '$1.');
  const proofL = proofLine(productName, proof);
  const cta = `Would you be open to a 15-minute call next week to see if this could help ${C}?`;
  const optOut = 'If this is not relevant, just reply "no thanks" and I will not follow up.';
  const p2a = `When I speak with ${roles}, one challenge comes up again and again: ${lowerFirst(pains[0] || 'too much manual work')}.`;
  const p2b = pains[1] ? `Another one I hear often: ${lowerFirst(pains[1])}.` : '';
  const extra = `Happy to keep it short and specific to how ${C} works today.`;
  const build = (parts) => [`Hi ${first},`, firstLine, parts.value, parts.proof, parts.cta, `Best,\n${sender}`].filter(Boolean).join('\n\n');
  let parts = { value: [p2a, angle, p2b].filter(Boolean).join(' '), proof: proofL.text, cta: `${cta} ${optOut}` };
  let body = build(parts);
  if (wordCount(body) < 120) { parts.cta = `${cta} ${extra} ${optOut}`; body = build(parts); }
  if (wordCount(body) < 120 && pains[2]) { parts.value += ` And for some teams, ${lowerFirst(pains[2])}.`; body = build(parts); }
  if (wordCount(body) > 160) { parts.value = [p2a, angle].join(' '); body = build(parts); }
  if (wordCount(body) > 160) { parts.cta = cta; body = build(parts); }
  const followups = FOLLOWUPS.slice(0, followupCount).map((t) => t
    .replace(/\{first\}/g, first).replace(/\{C\}/g, C)
    .replace('{pain}', lowerFirst(pains[0] || 'your current process'))
    .replace('{angle}', angle));
  return {
    subject: subject(icp.category, C, seed),
    body,
    cta_text: 'A 15-minute call next week',
    followups,
    proofGrounded: proofL.grounded,
  };
}

module.exports = { compose, subject, firstLineFrom, plural, proofLine };
