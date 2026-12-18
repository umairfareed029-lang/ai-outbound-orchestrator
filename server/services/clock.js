'use strict';
// Time source. Live campaigns use the real clock; sandbox campaigns use a simulated clock
// that the sandbox sending engine moves forward one day at a time.
const settings = require('./settings');

async function sandboxNow() {
  const v = await settings.get('sandbox_clock');
  if (v) return new Date(v);
  const start = new Date();
  start.setUTCHours(9, 0, 0, 0);
  await settings.set({ sandbox_clock: start.toISOString() });
  return start;
}

async function now(mode) {
  return mode === 'sandbox' ? sandboxNow() : new Date();
}

async function advanceSandbox(days = 1) {
  const cur = await sandboxNow();
  const next = new Date(cur.getTime() + days * 86400000);
  await settings.set({ sandbox_clock: next.toISOString() });
  return next;
}

// Date in a given IANA time zone as YYYY-MM-DD and weekday (0=Sunday).
function localParts(date, timeZone) {
  const fmt = new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
  return { ymd: `${parts.year}-${parts.month}-${parts.day}`, weekday };
}

module.exports = { now, sandboxNow, advanceSandbox, localParts };
