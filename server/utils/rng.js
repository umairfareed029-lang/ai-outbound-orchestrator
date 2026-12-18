'use strict';
// Deterministic pseudo-random numbers (mulberry32) seeded from a string, so sandbox data is reproducible.
const crypto = require('crypto');

function seedFrom(str) {
  return crypto.createHash('sha256').update(String(str)).digest().readUInt32LE(0);
}

function rng(seedStr) {
  let a = seedFrom(seedStr);
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    pick: (arr) => arr[Math.floor(next() * arr.length)],
    chance: (p) => next() < p,
    weighted: (pairs) => {
      const total = pairs.reduce((s, [, w]) => s + w, 0);
      let r = next() * total;
      for (const [v, w] of pairs) { if ((r -= w) < 0) return v; }
      return pairs[pairs.length - 1][0];
    },
  };
}

// A single uniform number in [0,1) for a given key.
const unit = (key) => seedFrom(key) / 4294967296;

module.exports = { rng, unit };
