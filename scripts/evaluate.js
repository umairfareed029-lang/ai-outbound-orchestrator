'use strict';
// Offline evaluation of the AI components (built-in engines) on the frozen datasets in tests/eval.
// Writes evidence/evaluation.json. Usage: node scripts/evaluate.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'aiobo-eval-'));
process.env.QUIET = '1';
const ROOT = path.resolve(__dirname, '..');
const EVAL = path.join(ROOT, 'tests', 'eval');
const { classify } = require('../server/agents/builtin/replyRules');
const guard = require('../server/agents/guardrail');
const icpRules = require('../server/agents/builtin/icpRules');
const icpAgent = require('../server/agents/icpAgent');
const copyAgent = require('../server/agents/copyAgent');
const world = require('../server/sandbox/world');
const { extract, factsFrom } = require('../server/connectors/scraper');
const { wordCount } = require('../server/utils/text');

const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const LABELS = ['interested', 'not_interested', 'ooo', 'follow_up_required', 'spam'];

function evalReplies(file) {
  const data = JSON.parse(fs.readFileSync(path.join(EVAL, file), 'utf8'));
  const cm = Object.fromEntries(LABELS.map((a) => [a, Object.fromEntries([...LABELS, 'unknown'].map((b) => [b, 0]))]));
  let correct = 0; let unsubOk = 0; let unsubN = 0; const errors = [];
  let confident = 0; let confidentCorrect = 0;
  for (const d of data) {
    const r = classify(d.text);
    cm[d.label][r.label]++;
    if (r.label === d.label) correct++; else errors.push({ id: d.id, expected: d.label, predicted: r.label, confidence: r.confidence, text: d.text.split('\n\nOn ')[0] });
    if (r.confidence >= 0.7) { confident++; if (r.label === d.label) confidentCorrect++; }
    if (d.label === 'not_interested') { unsubN++; if (r.unsubscribe === d.unsubscribe) unsubOk++; }
  }
  const per = {};
  for (const l of LABELS) {
    const tp = cm[l][l];
    const fp = LABELS.reduce((s, x) => s + (x !== l ? cm[x][l] : 0), 0);
    const fn = Object.entries(cm[l]).reduce((s, [k, v]) => s + (k !== l ? v : 0), 0);
    const p = tp + fp ? tp / (tp + fp) : 0; const r = tp + fn ? tp / (tp + fn) : 0;
    per[l] = { precision: +p.toFixed(3), recall: +r.toFixed(3), f1: +(p + r ? (2 * p * r) / (p + r) : 0).toFixed(3), support: tp + fn };
  }
  return {
    file, sha256: sha(path.join(EVAL, file)), n: data.length, accuracy: +(correct / data.length).toFixed(3),
    macroF1: +(LABELS.reduce((s, l) => s + per[l].f1, 0) / LABELS.length).toFixed(3), perClass: per, confusion: cm,
    unsubscribeFlagAccuracy: { correct: unsubOk, of: unsubN },
    highConfidence: { threshold: 0.7, predictions: confident, correct: confidentCorrect, coverage: +(confident / data.length).toFixed(3), accuracy: confident ? +(confidentCorrect / confident).toFixed(3) : null },
    errors,
  };
}

function evalGuardrail() {
  const cases = JSON.parse(fs.readFileSync(path.join(EVAL, 'guardrail_cases.json'), 'utf8'));
  let tp = 0; let fp = 0; let tn = 0; let fn = 0; const mismatches = [];
  for (const c of cases) {
    const r = guard.checkFirstLine(c.first_line, c.sources);
    const pred = r.ok ? 'pass' : 'fail';
    if (c.expected === 'fail' && pred === 'fail') tp++;
    else if (c.expected === 'pass' && pred === 'fail') fp++;
    else if (c.expected === 'pass') tn++;
    else fn++;
    if (pred !== c.expected) mismatches.push({ id: c.id, expected: c.expected, predicted: pred, reasons: r.reasons, first_line: c.first_line, sources: c.sources });
  }
  return {
    sha256: sha(path.join(EVAL, 'guardrail_cases.json')), n: cases.length, blockedCorrectly: tp, blockedWrongly: fp, passedCorrectly: tn, missed: fn,
    blockPrecision: +(tp / (tp + fp)).toFixed(3), blockRecall: +(tp / (tp + fn)).toFixed(3), accuracy: +((tp + tn) / cases.length).toFixed(3), mismatches,
  };
}

function profileOf(site) {
  const dir = path.join(ROOT, 'public', 'demo-sites', site);
  let text = ''; let main;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.html'))) {
    const e = extract(fs.readFileSync(path.join(dir, f), 'utf8'), `https://${site}.example/${f}`);
    if (f === 'index.html') main = e;
    text += `${e.text}\n`;
  }
  return { ...main, url: `https://${site}.example/`, text, word_count: wordCount(text), facts: factsFrom(text, `https://${site}.example/`) };
}

function evalIcp() {
  const fx = JSON.parse(fs.readFileSync(path.join(EVAL, 'icp_fixtures.json'), 'utf8'));
  const rows = fx.map((f) => {
    const r = icpRules.infer(profileOf(f.slug), 'United Kingdom');
    const out = { site: f.slug, expected: f.category, predicted: r.category, confidence: r.confidence };
    if (f.low_confidence) out.lowConfidenceDetected = r.confidence < 0.5;
    else {
      out.categoryCorrect = r.category === f.category;
      out.roleOverlap = r.buyer_roles.some((x) => f.roles_any.includes(x));
      out.sizeOverlap = r.company_size_buckets.some((x) => f.sizes_any.includes(x));
    }
    return out;
  });
  const clear = rows.filter((r) => r.categoryCorrect !== undefined);
  return {
    sha256: sha(path.join(EVAL, 'icp_fixtures.json')), n: rows.length,
    categoryAccuracy: `${clear.filter((r) => r.categoryCorrect).length}/${clear.length}`,
    roleOverlap: `${clear.filter((r) => r.roleOverlap).length}/${clear.length}`,
    sizeOverlap: `${clear.filter((r) => r.sizeOverlap).length}/${clear.length}`,
    lowConfidenceDetected: rows.filter((r) => r.lowConfidenceDetected).length,
    rows,
  };
}

function evalCopy() {
  const out = {};
  for (const [site, region] of [['brightdesk', 'United Kingdom'], ['routewise', 'United States'], ['pipelineforge', 'Canada'], ['classwise', 'Pakistan']]) {
    const profile = profileOf(site);
    const icp = icpAgent.normalize(icpRules.infer(profile, region), region);
    const campaign = { campaign_id: site, icp_definition: icp, website_profile: profile, cadence_config: { gaps: [3, 4, 7] } };
    const seller = copyAgent.sellerContext(campaign);
    const leads = world.generateLeads({ icp, region, count: 250, seed: `eval-${site}` });
    const m = { n: 0, subjectOk: 0, bodyOk: 0, firstLineOk: 0, grounded: 0, unsupportedClaims: 0, followupsOk: 0, bodyWords: [] };
    leads.forEach((l, i) => {
      l.lead_id = `${site}-${i}`;
      const s = copyAgent.builtin({ lead: l, campaign, icp, seller, sender: 'Umair Fareed', count: 3 });
      const sw = wordCount(s.subject); const bw = wordCount(s.body);
      m.n++; m.bodyWords.push(bw);
      if (sw >= 4 && sw <= 7) m.subjectOk++;
      if (bw >= 120 && bw <= 160) m.bodyOk++;
      if (wordCount(s.first_line) <= 28) m.firstLineOk++;
      if (s.grounded) m.grounded++;
      if (s.followups.length === 3) m.followupsOk++;
      m.unsupportedClaims += guard.unsupportedClaims([s.subject, s.body, ...s.followups].join('\n'), [...l.research.map((r) => r.text), seller.text]).length;
    });
    m.bodyWordsMin = Math.min(...m.bodyWords); m.bodyWordsMax = Math.max(...m.bodyWords);
    m.bodyWordsMean = +(m.bodyWords.reduce((a, b) => a + b, 0) / m.n).toFixed(1);
    delete m.bodyWords;
    out[site] = m;
  }
  return out;
}

const freeze = fs.readFileSync(path.join(ROOT, 'evidence', 'dataset-freeze.txt'), 'utf8');
const result = {
  generated_at: new Date().toISOString(),
  source_sha256: require('./checksum').sourceChecksum().sha256,
  note: 'Built-in rule engines only. All datasets were written by the developer before the corresponding rules; the test split was hashed before tuning (see evidence/dataset-freeze.txt).',
  testSplitHashMatchesFreeze: freeze.includes(sha(path.join(EVAL, 'replies_test.json'))),
  replyClassifier: { test: evalReplies('replies_test.json'), dev: evalReplies('replies_dev.json') },
  guardrail: evalGuardrail(),
  icp: evalIcp(),
  copy: evalCopy(),
};
fs.mkdirSync(path.join(ROOT, 'evidence'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'evidence', 'evaluation.json'), JSON.stringify(result, null, 2));
const t = result.replyClassifier.test;
console.log(`Reply classifier (test, n=${t.n}): accuracy ${t.accuracy}, macro F1 ${t.macroF1}; dev accuracy ${result.replyClassifier.dev.accuracy}`);
console.log(`Guardrail (n=${result.guardrail.n}): accuracy ${result.guardrail.accuracy}, block precision ${result.guardrail.blockPrecision}, block recall ${result.guardrail.blockRecall}`);
console.log(`ICP fixtures: category ${result.icp.categoryAccuracy}, roles ${result.icp.roleOverlap}, sizes ${result.icp.sizeOverlap}, low-confidence detected ${result.icp.lowConfidenceDetected}`);
for (const [k, v] of Object.entries(result.copy)) console.log(`Copy ${k}: n=${v.n} subject ${v.subjectOk} body ${v.bodyOk} grounded ${v.grounded} claims ${v.unsupportedClaims} words ${v.bodyWordsMin}-${v.bodyWordsMax}`);
console.log(`test hash matches freeze: ${result.testSplitHashMatchesFreeze}`);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
