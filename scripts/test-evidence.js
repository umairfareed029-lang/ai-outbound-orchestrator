'use strict';
// Runs the whole test suite N times and records the result as evidence.
// Usage: node scripts/test-evidence.js [--runs 5]
// With TEST_PG_URL set, every test file gets a fresh database on that PostgreSQL server.
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { sourceChecksum } = require('./checksum');

const ROOT = path.join(__dirname, '..');
const runs = Number((process.argv.join(' ').match(/--runs[ =](\d+)/) || [])[1] || 1);
const dbKind = process.env.TEST_PG_URL ? 'postgres' : 'pglite';
const files = ['unit', 'api', 'e2e'].flatMap((d) => fs.readdirSync(path.join(ROOT, 'tests', d)).filter((f) => f.endsWith('.test.js')).sort().map((f) => `tests/${d}/${f}`));

const results = [];
let lastTap = '';
for (let i = 1; i <= runs; i++) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, ['--test', '--test-concurrency=2', '--test-reporter=tap', ...files], { cwd: ROOT, encoding: 'utf8', env: process.env, maxBuffer: 64 * 1024 * 1024 });
  const tap = r.stdout || '';
  const num = (k) => Number((tap.match(new RegExp(`^# ${k} (\\d+)`, 'm')) || [])[1] || 0);
  const cases = [...tap.matchAll(/^(ok|not ok) \d+ - (.+)$/gm)].map((m) => ({ id: m[2].split(' ')[0], name: m[2], ok: m[1] === 'ok' }));
  results.push({ run: i, tests: num('tests'), pass: num('pass'), fail: num('fail'), seconds: Math.round((Date.now() - t0) / 100) / 10, exitCode: r.status, cases });
  lastTap = tap;
  console.log(`run ${i}: ${num('pass')} of ${num('tests')} passed (${results[i - 1].seconds} s)`);
}
const { sha256, files: n } = sourceChecksum();
const out = {
  generated_at: new Date().toISOString(),
  source_sha256: sha256,
  source_files: n,
  node: process.version,
  platform: `${process.platform} ${process.arch}`,
  database: dbKind === 'postgres' ? 'PostgreSQL server (fresh database per test file)' : 'PGlite (embedded PostgreSQL, fresh folder per test file)',
  runs: results.map(({ cases, ...r }) => r),
  cases: results[results.length - 1].cases,
};
fs.mkdirSync(path.join(ROOT, 'evidence'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'evidence', `tests-${dbKind}.json`), JSON.stringify(out, null, 2));
fs.writeFileSync(path.join(ROOT, 'evidence', `tests-${dbKind}.tap.txt`), lastTap);
process.exit(results.every((r) => r.fail === 0 && r.exitCode === 0) ? 0 : 1);
