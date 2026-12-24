'use strict';
// Free email checker (live): format, role, free-mail and disposable rules plus a DNS lookup of the domain's
// MX records. It needs no account or key. It cannot prove that a mailbox exists (that needs a paid verifier or
// SMTP probing, which mail servers often block), so addresses built from a guessed pattern stay "risky".
const dns = require('dns');
const rules = require('./emailRules');

const CACHE_MS = 60 * 60 * 1000;
const cache = new Map(); // domain -> { mail, at }

async function lookupMail(domain, resolver) {
  const hit = cache.get(domain);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.mail;
  let mail;
  try {
    const mx = await resolver.resolveMx(domain);
    // a single MX of "." (RFC 7505) means the domain accepts no mail
    mail = mx.length && !(mx.length === 1 && (mx[0].exchange === '' || mx[0].exchange === '.')) ? 'mx' : 'none';
  } catch (e) {
    if (['ENODATA', 'ENOTFOUND', 'NXDOMAIN'].includes(e.code)) {
      try {
        const a = await resolver.resolve4(domain);
        mail = a.length ? 'a_only' : 'none';
      } catch (e2) {
        mail = ['ENODATA', 'ENOTFOUND', 'NXDOMAIN'].includes(e2.code) ? 'none' : 'unknown';
      }
    } else {
      mail = 'unknown'; // timeout or server failure: not proof either way
    }
  }
  cache.set(domain, { mail, at: Date.now() });
  return mail;
}

function create({ timeoutMs = 5000 } = {}) {
  const resolver = new dns.promises.Resolver({ timeout: timeoutMs, tries: 2 });
  return {
    name: 'emailcheck',
    async verify(email, { confidence } = {}) {
      const e = String(email || '').toLowerCase();
      if (!rules.syntaxOk(e)) return rules.classify({ email: e, confidence, mail: 'mx' });
      const mail = await lookupMail(e.split('@')[1], resolver);
      return rules.classify({ email: e, confidence, mail });
    },
  };
}

function clearCache() { cache.clear(); }

module.exports = { create, lookupMail, clearCache };
