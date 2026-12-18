'use strict';
// Central error handler: AppErrors become clean JSON; anything else is logged and returned as 500.
const config = require('../config');
const { AppError, ProviderError } = require('../utils/errors');

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, _next) {
  if (err instanceof AppError) return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
  if (err instanceof ProviderError) return res.status(502).json({ error: { code: 'provider_error', message: err.message } });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'bad_json', message: 'The request body is not valid JSON.' } });
  if (err.type === 'entity.too.large' || err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: { code: 'too_large', message: 'The upload is too large.' } });
  if (!config.quiet) console.error('[error]', req.method, req.originalUrl, err);
  return res.status(500).json({ error: { code: 'server_error', message: 'Something went wrong on the server. The error has been logged.' } });
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

module.exports = { errorHandler, wrap };
