'use strict';
// Lead CSV format from the engine document (section 3) used for snapshots, exports and imports.
const csv = require('../utils/csv');
const normalize = require('../connectors/normalize');

const COLUMNS = [
  'lead_id', 'first_name', 'last_name', 'title', 'company_name', 'company_website', 'company_linkedin', 'person_linkedin', 'email',
  'email_verification_status', 'city', 'country', 'industry', 'company_size_bucket', 'source', 'search_link', 'added_at', 'notes',
  'status', 'reply_label', 'ai_generated_subject', 'ai_generated_firstline', 'ai_generated_body', 'ai_generated_followups',
];

function toRecord(lead, seq) {
  return {
    ...lead,
    email_verification_status: lead.verification_status || '',
    added_at: lead.added_at ? new Date(lead.added_at).toISOString() : '',
    ai_generated_subject: seq ? seq.subject : '',
    ai_generated_firstline: seq ? seq.first_line : '',
    ai_generated_body: seq ? seq.body : '',
    ai_generated_followups: seq && seq.followups ? JSON.stringify(seq.followups) : '',
  };
}

function exportCsv(rows) {
  return csv.stringify(COLUMNS, rows.map((r) => toRecord(r, r.sequence)));
}

// Validates an uploaded CSV. Returns usable leads and a list of row errors (row numbers are 1-based, header = row 1).
function importCsv(text, maxRows = 10000) {
  const { header, records } = csv.parse(text);
  const errors = [];
  if (!header.includes('email') && !header.includes('email_address')) errors.push({ row: 1, error: 'The CSV needs an "email" column.' });
  if (!header.includes('first_name') && !header.includes('full_name')) errors.push({ row: 1, error: 'The CSV needs a "first_name" (or "full_name") column.' });
  if (errors.length) return { leads: [], errors };
  if (records.length > maxRows) errors.push({ row: 0, error: `Only the first ${maxRows} rows are imported.` });
  const leads = [];
  const seen = new Set();
  records.slice(0, maxRows).forEach((r, i) => {
    const lead = normalize.lead({ ...r, email: r.email || r.email_address, person_linkedin: r.person_linkedin || r.linkedin, source: 'csv' });
    if (!lead.email) { errors.push({ row: i + 2, error: 'missing or invalid email' }); return; }
    if (!lead.first_name) { errors.push({ row: i + 2, error: 'missing first name' }); return; }
    if (seen.has(lead.email)) { errors.push({ row: i + 2, error: 'duplicate email in file' }); return; }
    seen.add(lead.email);
    if (r.notes) lead.research = [{ text: r.notes, source_url: lead.company_website, kind: 'csv_note' }];
    leads.push(lead);
  });
  return { leads, errors };
}

// Checks the rows that will be uploaded to Instantly (engine doc, error case E).
function validateForUpload(items) {
  const problems = [];
  for (const { lead, sequence } of items) {
    if (!lead.email || !normalize.EMAIL_RE.test(lead.email)) problems.push(`${lead.lead_id}: invalid email`);
    if (!sequence || !sequence.subject || !sequence.body) problems.push(`${lead.lead_id}: missing copy`);
    if (!lead.first_name) problems.push(`${lead.lead_id}: missing first name`);
  }
  return problems;
}

module.exports = { COLUMNS, exportCsv, importCsv, validateForUpload, toRecord };
