'use strict';
// Shared HTTP helper for provider connectors: timeouts, JSON handling and error classification.
const { ProviderError } = require('../utils/errors');

async function request(provider, url, { method = 'GET', headers = {}, body, timeoutMs = 30000, raw = false } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
    });
  } catch (e) {
    throw new ProviderError(provider, e.name === 'AbortError' ? `timed out after ${timeoutMs} ms` : `network error (${e.message})`, { retryable: true, code: 'network' });
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let data = null;
  if (!raw) {
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  }
  if (!res.ok) {
    const msg = (data && (data.message || data.error || data.detail)) || text.slice(0, 200) || res.statusText;
    const retryable = res.status === 429 || res.status >= 500;
    const code = res.status === 429 ? 'rate_limited' : res.status === 401 || res.status === 403 ? 'auth' : res.status === 402 ? 'payment_required' : 'http_error';
    const err = new ProviderError(provider, `HTTP ${res.status}: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`, { status: res.status, retryable, code });
    const ra = res.headers.get('retry-after');
    if (ra) err.retryAfterMs = Number(ra) * 1000;
    throw err;
  }
  return raw ? text : data;
}

module.exports = { request };
