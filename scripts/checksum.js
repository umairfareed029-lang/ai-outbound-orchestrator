'use strict';
// Release checksum: SHA-256 over every source file of the application, its tests and the demo websites.
// Documentation, evidence, data, node_modules and the built console (client/dist) are not included, so the
// value only changes when code changes. Line endings are normalised so a Windows checkout gives the same value.
// Usage: npm run checksum
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const INCLUDE = ['server', 'scripts', 'tests', 'public', 'client/src', 'client/index.html', 'client/package.json', 'client/vite.config.js', 'package.json', 'Start AI-OBO.command'];
const SKIP = new Set(['node_modules', 'dist', 'data', 'evidence']);

function walk(rel, out) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) return;
  if (fs.statSync(abs).isDirectory()) {
    for (const name of fs.readdirSync(abs).sort()) if (!SKIP.has(name) && !name.startsWith('.')) walk(`${rel}/${name}`, out);
  } else out.push(rel);
}

function sourceChecksum() {
  const files = [];
  for (const r of INCLUDE) walk(r, files);
  files.sort();
  const h = crypto.createHash('sha256');
  for (const f of files) {
    const text = fs.readFileSync(path.join(ROOT, f)).toString('utf8').replace(/\r\n/g, '\n');
    h.update(`${f}\0${crypto.createHash('sha256').update(text).digest('hex')}\n`);
  }
  return { sha256: h.digest('hex'), files: files.length };
}

module.exports = { sourceChecksum };
if (require.main === module) {
  const { sha256, files } = sourceChecksum();
  console.log(`Source checksum (SHA-256 of ${files} files): ${sha256}`);
}
