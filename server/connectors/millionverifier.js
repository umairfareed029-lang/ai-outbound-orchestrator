'use strict';
// MillionVerifier connector (live). Single real-time verification, API v3 (checked December 2026).
const { request } = require('./http');
const { ProviderError } = require('../utils/errors');

// Maps MillionVerifier results to the three statuses in the SDD Lead entity.
function mapResult(result) {
  if (result === 'ok') return 'valid';
  if (result === 'catch_all' || result === 'unknown') return 'risky';
  return 'invalid'; // invalid, disposable
}

function create({ apiKey, config = {} }) {
  const base = (config.baseUrl || 'https://api.millionverifier.com/api/v3').replace(/\/$/, '');
  return {
    name: 'millionverifier',
    mapResult,
    async test() {
      const data = await request('millionverifier', `${base}/credits?api=${encodeURIComponent(apiKey)}`);
      if (data && data.error) throw new ProviderError('millionverifier', data.error, { code: 'auth' });
      return { ok: true, detail: `Connected. Credits: ${data && data.credits !== undefined ? data.credits : 'unknown'}.` };
    },
    async verify(email) {
      const data = await request('millionverifier', `${base}/?api=${encodeURIComponent(apiKey)}&email=${encodeURIComponent(email)}&timeout=20`, { timeoutMs: 30000 });
      if (data && data.error) {
        const fatal = /apikey|api key|credits|blocked/i.test(data.error);
        throw new ProviderError('millionverifier', data.error, { retryable: !fatal, code: fatal ? 'auth' : 'provider_error' });
      }
      if (data.result === 'error') throw new ProviderError('millionverifier', `could not verify ${email}`, { retryable: true });
      return { result: data.result, status: mapResult(data.result), quality: data.quality, subresult: data.subresult };
    },
  };
}

module.exports = { create, mapResult };
