'use strict';
// Hallucination guardrail (engine doc, error case H). A personalised first line is accepted only if
//  1. it is at most 28 words,
//  2. it repeats at least five consecutive words from a real source snippet (website / provider data),
//  3. every number in it appears in the sources, and
//  4. it makes no "risky" claim (funding, awards, rankings, acquisitions, LinkedIn posts, ...) that the
//     sources do not contain.
// The same claim check is applied to the whole email.
const { wordCount, longestCommonRun, numbersIn, normalize } = require('../utils/text');

const MIN_RUN = 5;
const MAX_FIRST_LINE_WORDS = 28;

const RISKY = [
  ['funding', /\bfund(?:ing|ed|raise|raising)\b/], ['raised', /\braised\b/], ['series round', /\bseries [a-e]\b/],
  ['investment round', /\b(?:seed|investment|funding) round\b/], ['investors', /\binvestors?\b/], ['award', /\bawards?\b|\bawarded\b/],
  ['winner', /\bwinners?\b|\bwinning\b/], ['won', /\bwon\b/], ['acquisition', /\bacquir(?:ed|es|ing)\b|\bacquisition\b/],
  ['ipo', /\bipo\b|\bwent public\b/], ['unicorn', /\bunicorn\b/], ['ranking', /\branked\b|\branking\b/],
  ['top N', /\btop \d+\b/], ['number one', /\bnumber one\b|#1\b/], ['fastest growing', /\bfastest[ -]growing\b/],
  ['market leader', /\bmarket leaders?\b|\bindustry leaders?\b/], ['leading', /\bleading\b/], ['best in class', /\bbest[ -]in[ -]class\b/],
  ['record', /\brecord\b/], ['press', /\bfeatured in\b|\bforbes\b|\btechcrunch\b|\binc 5000\b/],
  ['linkedin post', /\blinkedin post\b|\byour (?:latest|recent) post\b/], ['revenue', /\brevenue\b|\bturnover\b/],
];

function claimsIn(text) {
  const t = String(text || '').toLowerCase();
  return RISKY.filter(([, re]) => re.test(t)).map(([name]) => name);
}

// Risky claims in `text` that none of the `sources` support.
function unsupportedClaims(text, sources) {
  const src = (sources || []).map((s) => String(s || '').toLowerCase()).join(' \n ');
  return claimsIn(text).filter((name) => !RISKY.find(([n]) => n === name)[1].test(src));
}

function checkFirstLine(firstLine, snippets) {
  const reasons = [];
  const texts = (snippets || []).map((s) => (typeof s === 'string' ? s : s.text)).filter(Boolean);
  const n = wordCount(firstLine);
  if (!n) reasons.push('empty');
  if (n > MAX_FIRST_LINE_WORDS) reasons.push(`too_long:${n}_words`);
  let best = { length: 0, phrase: '', index: -1 };
  texts.forEach((t, i) => {
    const run = longestCommonRun(firstLine, t);
    if (run.length > best.length) best = { ...run, index: i };
  });
  if (best.length < MIN_RUN) reasons.push(`not_grounded:${best.length}_shared_words`);
  const srcNumbers = new Set(texts.flatMap((t) => numbersIn(t)));
  const badNumbers = numbersIn(firstLine).filter((x) => !srcNumbers.has(x));
  if (badNumbers.length) reasons.push(`number_not_in_source:${badNumbers.join('|')}`);
  for (const c of unsupportedClaims(firstLine, texts)) reasons.push(`unsupported_claim:${c}`);
  return {
    ok: reasons.length === 0,
    reasons,
    sharedWords: best.length,
    phrase: best.phrase,
    snippetIndex: best.index,
    snippet: best.index >= 0 ? texts[best.index] : null,
  };
}

// Neutral opening line used when no grounded line can be produced.
function safeFirstLine(lead) {
  const where = lead.country ? ` in ${/^United|Netherlands/.test(lead.country) ? 'the ' : ''}${lead.country}` : '';
  const what = lead.industry ? `${normalize(lead.industry).replace(/ and /g, ' & ')} companies` : 'companies';
  return `I came across ${lead.company_name || 'your company'} while researching ${what}${where}.`;
}

module.exports = { checkFirstLine, unsupportedClaims, claimsIn, safeFirstLine, MIN_RUN, MAX_FIRST_LINE_WORDS };
