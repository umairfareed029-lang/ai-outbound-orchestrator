'use strict';
// Small text helpers shared by the agents, the guardrail and the scraper.

const words = (s) => String(s || '').trim().split(/\s+/).filter(Boolean);
const wordCount = (s) => words(s).length;

// Lower-case, strip punctuation and collapse spaces so that phrases can be compared.
function normalize(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/[^a-z0-9%$£€' ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitSentences(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"“])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

// Longest run of consecutive identical normalized words shared by a and b.
function longestCommonRun(a, b) {
  const x = normalize(a).split(' ').filter(Boolean);
  const y = normalize(b).split(' ').filter(Boolean);
  let best = 0;
  let bestPhrase = '';
  const prev = new Array(y.length + 1).fill(0);
  for (let i = 1; i <= x.length; i++) {
    let diag = 0;
    for (let j = 1; j <= y.length; j++) {
      const tmp = prev[j];
      if (x[i - 1] === y[j - 1]) {
        prev[j] = diag + 1;
        if (prev[j] > best) { best = prev[j]; bestPhrase = x.slice(i - best, i).join(' '); }
      } else prev[j] = 0;
      diag = tmp;
    }
  }
  return { length: best, phrase: bestPhrase };
}

// Numbers mentioned in a text (e.g. "38", "14", "18", "5", "2026").
function numbersIn(s) {
  return (String(s || '').replace(/(\d),(\d)/g, '$1$2').match(/\d+(?:\.\d+)?/g) || []);
}

const capitalize = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const lowerFirst = (s) => (s && !/^[A-Z]{2}/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const trimTo = (s, n) => (String(s || '').length > n ? `${String(s).slice(0, n - 1)}…` : String(s || ''));

// Remove the quoted original message and signature blocks from an email reply.
function stripQuoted(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  for (const line of lines) {
    if (/^\s*>/.test(line)) break;
    if (/^\s*On .{3,120}wrote:\s*$/i.test(line)) break;
    if (/^\s*-{2,}\s*Original Message\s*-{2,}/i.test(line)) break;
    if (/^\s*From:\s.+@/i.test(line)) break;
    out.push(line);
  }
  return out.join('\n').trim();
}

// Finds a normalised phrase (lower case, no punctuation) inside the original text and returns it with the original
// capitals and punctuation, e.g. 'lattice cloud runs' -> 'Lattice Cloud runs'. Returns the phrase itself if not found.
function originalPhrase(text, phrase) {
  if (!text || !phrase) return phrase || null;
  const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(phrase.split(' ').filter(Boolean).map(esc).join("[^A-Za-z0-9%$£€']+"), 'i');
  const m = String(text).match(re);
  return m ? m[0] : phrase;
}

module.exports = { originalPhrase, words, wordCount, normalize, splitSentences, longestCommonRun, numbersIn, capitalize, lowerFirst, trimTo, stripQuoted };
