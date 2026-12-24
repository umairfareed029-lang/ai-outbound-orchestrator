'use strict';
// Free email checks shared by the live and sandbox email checkers, and the email-pattern builder used by the
// Claude research connector. No paid verification service is used: an address is judged on its format, on
// whether its domain can receive mail (DNS MX records), on whether it is a role, free-mail or disposable address,
// and on how the address was found (published on a page, built from a pattern seen on the web, or guessed).
const { EMAIL_RE } = require('./normalize');

// Shared mailboxes rather than a named person: sending to them reaches a team and draws more complaints.
const ROLE_LOCALS = new Set(['info', 'sales', 'contact', 'hello', 'admin', 'support', 'office', 'team', 'enquiries', 'inquiries',
  'marketing', 'hr', 'jobs', 'careers', 'billing', 'accounts', 'help', 'mail', 'press', 'media', 'noreply', 'no-reply', 'webmaster', 'postmaster']);

// Personal mail providers: a B2B campaign should reach work addresses.
const FREE_MAIL = new Set(['gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.uk', 'outlook.com', 'hotmail.com', 'hotmail.co.uk', 'live.com',
  'aol.com', 'icloud.com', 'me.com', 'proton.me', 'protonmail.com', 'gmx.com', 'gmx.de', 'web.de', 'mail.com', 'yandex.com', 'zoho.com']);

// Throwaway inbox services.
const DISPOSABLE = new Set(['mailinator.com', 'guerrillamail.com', '10minutemail.com', 'tempmail.com', 'temp-mail.org', 'yopmail.com',
  'trashmail.com', 'getnada.com', 'sharklasers.com', 'dispostable.com', 'maildrop.cc', 'throwawaymail.com', 'fakeinbox.com', 'mintemail.com']);

// Email patterns Claude may report for a company, and how each builds an address.
const PATTERNS = {
  'first.last': (f, l) => `${f}.${l}`,
  firstlast: (f, l) => `${f}${l}`,
  first: (f) => f,
  flast: (f, l) => `${f[0]}${l}`,
  'f.last': (f, l) => `${f[0]}.${l}`,
  first_last: (f, l) => `${f}_${l}`,
  'first-last': (f, l) => `${f}-${l}`,
  'last.first': (f, l) => `${l}.${f}`,
  firstl: (f, l) => `${f}${l[0]}`,
  last: (f, l) => l,
};

// Lower-case ASCII form of a name for an address: "Zoë O'Brien-Hart" -> "zoe", "obrienhart".
function asciiName(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]/g, '');
}

function domainOf(urlOrDomain) {
  const t = String(urlOrDomain || '').trim().toLowerCase();
  if (!t) return null;
  try {
    const host = new URL(/^https?:\/\//.test(t) ? t : `https://${t}`).hostname.replace(/^www\./, '');
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : null;
  } catch {
    return null;
  }
}

function buildEmail(pattern, firstName, lastName, domain) {
  const f = asciiName(firstName);
  const l = asciiName(lastName);
  const fn = PATTERNS[pattern];
  if (!fn || !f || !domain || (!l && pattern !== 'first')) return null;
  return `${fn(f, l)}@${domain}`;
}

function syntaxOk(email) {
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) return false;
  const [local, domain] = email.split('@');
  return local.length <= 64 && !local.startsWith('.') && !local.endsWith('.') && !local.includes('..') && !domain.includes('..');
}

// Judges one address. `mail` is the DNS answer for its domain: 'mx' (MX records found), 'a_only' (no MX but an
// A record, which RFC 5321 allows as a fallback), 'none' (cannot receive mail) or 'unknown' (DNS did not answer).
// `confidence` is how the address was found; addresses imported by the owner (no confidence) count as published.
function classify({ email, confidence, mail }) {
  const e = String(email || '').toLowerCase();
  if (!syntaxOk(e)) return { status: 'invalid', result: 'bad_syntax' };
  const [local, domain] = e.split('@');
  if (DISPOSABLE.has(domain)) return { status: 'invalid', result: 'disposable' };
  if (mail === 'none') return { status: 'invalid', result: 'no_mail_server' };
  if (mail === 'unknown') return { status: 'risky', result: 'dns_unknown' };
  if (ROLE_LOCALS.has(local)) return { status: 'risky', result: 'role_address' };
  if (FREE_MAIL.has(domain)) return { status: 'risky', result: 'free_mail' };
  if (mail === 'a_only') return { status: 'risky', result: 'a_record_only' };
  if (confidence === 'guessed') return { status: 'risky', result: 'pattern_guess' };
  return { status: 'valid', result: confidence === 'pattern' ? 'ok_pattern' : 'ok_published' };
}

module.exports = { ROLE_LOCALS, FREE_MAIL, DISPOSABLE, PATTERNS, asciiName, domainOf, buildEmail, syntaxOk, classify };
