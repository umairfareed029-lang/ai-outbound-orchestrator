'use strict';
// Public webhook endpoint for Instantly. Authenticated with a shared secret (header X-AIOBO-Token
// or ?token=) because Instantly does not sign its webhooks.
const crypto = require('crypto');
const { getSecrets } = require('../config');
const { unauthorized, badRequest } = require('../utils/errors');
const webhooks = require('../services/webhooks');

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

exports.instantly = async (req, res) => {
  const token = req.get('x-aiobo-token') || req.query.token;
  if (!safeEqual(token, getSecrets().webhookToken)) throw unauthorized('Invalid webhook token.');
  const events = Array.isArray(req.body) ? req.body : [req.body];
  if (!events.length || events.some((e) => !e || typeof e !== 'object' || !e.event_type)) throw badRequest('Expected an Instantly webhook event with event_type.');
  const results = [];
  for (const e of events.slice(0, 100)) results.push(await webhooks.processInstantlyEvent(e));
  res.status(202).json({ received: results.length, results });
};
