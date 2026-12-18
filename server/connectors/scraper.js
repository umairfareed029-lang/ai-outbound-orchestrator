'use strict';
// Website scraper: fetches the home page and up to three useful inner pages (about, product,
// customers, pricing, services), strips scripts and navigation, and returns readable text plus
// short factual sentences that the copywriter may quote.
const { parseDocument } = require('htmlparser2');
const du = require('domutils');
const { ProviderError } = require('../utils/errors');
const { splitSentences, wordCount } = require('../utils/text');

const MAX_BYTES = 1_500_000;
const INNER = /(about|company|who-we-are|product|solution|platform|customer|case|pricing|service|features)/i;

async function get(url, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: ctrl.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AI-Outbound-Orchestrator/1.0; +research)', Accept: 'text/html,application/xhtml+xml' },
    });
    if (!res.ok) throw new ProviderError('scraper', `HTTP ${res.status} for ${url}`, { status: res.status, retryable: res.status >= 500 || res.status === 429 });
    const type = res.headers.get('content-type') || '';
    if (!/html|text\/plain/i.test(type)) throw new ProviderError('scraper', `not an HTML page (${type || 'unknown type'})`);
    const buf = Buffer.from(await res.arrayBuffer());
    return { html: buf.subarray(0, MAX_BYTES).toString('utf8'), finalUrl: res.url || url };
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    throw new ProviderError('scraper', e.name === 'AbortError' ? `timed out loading ${url}` : `could not load ${url} (${e.message})`, { retryable: true });
  } finally {
    clearTimeout(timer);
  }
}

function extract(html, pageUrl) {
  const doc = parseDocument(html, { decodeEntities: true });
  const all = (tag) => du.getElementsByTagName(tag, doc, true);
  const clean = (node) => du.textContent(node).replace(/\s+/g, ' ').trim();
  const meta = (attr, value) => {
    const m = all('meta').find((e) => (du.getAttributeValue(e, attr) || '').toLowerCase() === value);
    return m ? (du.getAttributeValue(m, 'content') || '').trim() : '';
  };
  const title = all('title')[0] ? clean(all('title')[0]) : '';
  const description = meta('name', 'description') || meta('property', 'og:description');
  const siteName = meta('property', 'og:site_name');
  const links = [];
  for (const a of all('a')) {
    try {
      const u = new URL(du.getAttributeValue(a, 'href') || '', pageUrl);
      if (/^https?:$/.test(u.protocol)) links.push(u.toString().split('#')[0]);
    } catch { /* ignore bad links */ }
  }
  for (const tag of ['script', 'style', 'noscript', 'svg', 'iframe', 'nav', 'form', 'template']) all(tag).forEach((e) => du.removeElement(e));
  const BLOCKS = new Set(['h1', 'h2', 'h3', 'p', 'li', 'blockquote', 'td']);
  const blocks = du.findAll((e) => BLOCKS.has(e.name), doc.children).map(clean).filter((t) => t && wordCount(t) >= 3);
  const text = [...new Set(blocks)].join('\n');
  const h1 = all('h1')[0] ? clean(all('h1')[0]) : '';
  return { title, description, siteName, h1, text, links };
}

// Sentences worth quoting: concrete, 6-40 words, not marketing filler such as cookie banners.
function factsFrom(text, url) {
  const out = [];
  for (const s of splitSentences(text.replace(/\n/g, '. ').replace(/\.\.+/g, '.'))) {
    const n = wordCount(s);
    if (n < 6 || n > 40) continue;
    if (/cookie|privacy policy|javascript|all rights reserved|subscribe to our newsletter|fictional company/i.test(s)) continue;
    out.push({ text: s.replace(/\s+/g, ' ').trim(), source_url: url });
  }
  return out;
}

async function fetchSite(inputUrl, { timeoutMs = 15000, maxInner = 3 } = {}) {
  let url;
  try {
    url = new URL(/^https?:\/\//i.test(inputUrl) ? inputUrl : `https://${inputUrl}`).toString();
  } catch {
    throw new ProviderError('scraper', 'the website address is not a valid URL');
  }
  const home = await get(url, timeoutMs);
  const main = extract(home.html, home.finalUrl);
  const origin = new URL(home.finalUrl).origin;
  const inner = [...new Set(main.links.filter((l) => l.startsWith(origin) && l !== home.finalUrl && INNER.test(new URL(l).pathname)))].slice(0, maxInner);
  const pages = [{ url: home.finalUrl, ...main }];
  for (const link of inner) {
    try {
      const p = await get(link, timeoutMs);
      pages.push({ url: p.finalUrl, ...extract(p.html, p.finalUrl) });
    } catch { /* inner pages are optional */ }
  }
  const text = pages.map((p) => p.text).join('\n');
  const facts = pages.flatMap((p) => factsFrom(p.text, p.url));
  return {
    url: home.finalUrl,
    title: main.title,
    site_name: main.siteName || null,
    h1: main.h1,
    description: main.description,
    pages: pages.map((p) => p.url),
    text: text.slice(0, 12000),
    word_count: wordCount(text),
    facts: facts.slice(0, 40),
    fetched_at: new Date().toISOString(),
  };
}

module.exports = { fetchSite, extract, factsFrom };
