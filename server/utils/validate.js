'use strict';
// Input validation helpers. Each throws a 400 AppError with a message the console can show as is.
const { badRequest } = require('./errors');

function str(v, name, { min = 0, max = 255, required = false } = {}) {
  const s = v === undefined || v === null ? '' : String(v).trim();
  if (required && !s) throw badRequest(`${name} is required.`);
  if (s && s.length < min) throw badRequest(`${name} must be at least ${min} characters.`);
  if (s.length > max) throw badRequest(`${name} must be at most ${max} characters.`);
  return s;
}

function int(v, name, { min = -Infinity, max = Infinity, required = true, fallback } = {}) {
  if ((v === undefined || v === null || v === '') && !required) return fallback;
  const n = Number(v);
  if (!Number.isInteger(n)) throw badRequest(`${name} must be a whole number.`);
  if (n < min || n > max) throw badRequest(`${name} must be between ${min} and ${max}.`);
  return n;
}

function num(v, name, { min = -Infinity, max = Infinity } = {}) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw badRequest(`${name} must be a number between ${min} and ${max}.`);
  return n;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
function email(v, name = 'Email') {
  const s = str(v, name, { required: true, max: 254 }).toLowerCase();
  if (!EMAIL.test(s)) throw badRequest(`${name} is not a valid email address.`);
  return s;
}

function url(v, name = 'URL') {
  const s = str(v, name, { required: true, max: 2048 });
  let u;
  try { u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`); } catch { throw badRequest(`${name} is not a valid web address.`); }
  if (!/^https?:$/.test(u.protocol) || !u.hostname.includes('.') && u.hostname !== 'localhost') throw badRequest(`${name} is not a valid web address.`);
  return u.toString();
}

function oneOf(v, name, options) {
  if (!options.includes(v)) throw badRequest(`${name} must be one of: ${options.join(', ')}.`);
  return v;
}

// "2, 4, 7" -> [2,4,7]: 2-4 follow-up gaps, each 1-30 days.
function cadence(v) {
  const parts = (Array.isArray(v) ? v.join(',') : String(v || '')).split(',').map((x) => x.trim()).filter(Boolean);
  if (parts.length < 2 || parts.length > 4) throw badRequest('Sending cadence needs 2 to 4 comma-separated numbers (days between follow-ups), e.g. 3, 4, 7.');
  return parts.map((p) => {
    if (!/^\d+$/.test(p)) throw badRequest('Sending cadence must contain whole numbers only, e.g. 3, 4, 7.');
    const n = Number(p);
    if (n < 1 || n > 30) throw badRequest('Each cadence gap must be between 1 and 30 days.');
    return n;
  });
}

function password(v) {
  const s = String(v || '');
  if (s.length < 8) throw badRequest('Password must be at least 8 characters.');
  if (s.length > 72) throw badRequest('Password must be at most 72 characters.');
  if (!/[A-Za-z]/.test(s) || !/[0-9]/.test(s)) throw badRequest('Password must contain letters and numbers.');
  return s;
}

function timeZone(v) {
  const s = str(v, 'Time zone', { required: true, max: 64 });
  try { new Intl.DateTimeFormat('en-GB', { timeZone: s }); } catch { throw badRequest('Time zone is not valid.'); }
  return s;
}

function schedule(v = {}) {
  const tz = timeZone(v.timezone || 'Europe/London');
  const days = Array.isArray(v.days) ? [...new Set(v.days.map(Number))].sort() : [1, 2, 3, 4, 5];
  if (!days.length || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw badRequest('Choose at least one sending day.');
  const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
  const from = v.from || '09:00';
  const to = v.to || '17:00';
  if (!hhmm.test(from) || !hhmm.test(to)) throw badRequest('Sending hours must be in HH:MM format.');
  if (from >= to) throw badRequest('The sending window must end after it starts.');
  return { timezone: tz, days, from, to };
}

const uuid = (v, name = 'id') => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || ''))) throw badRequest(`Invalid ${name}.`);
  return v;
};

module.exports = { str, int, num, email, url, oneOf, cadence, password, timeZone, schedule, uuid };
