'use strict';
// Application error carrying an HTTP status and a stable machine-readable code.
class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    if (details) this.details = details;
  }
}
const badRequest = (message, details) => new AppError(400, 'bad_request', message, details);
const unauthorized = (message = 'Please sign in.') => new AppError(401, 'unauthorized', message);
const forbidden = (message = 'You do not have permission to do this.') => new AppError(403, 'forbidden', message);
const notFound = (what = 'Record') => new AppError(404, 'not_found', `${what} not found.`);
const conflict = (message) => new AppError(409, 'conflict', message);

// Error raised by provider connectors. `retryable` tells the job runner whether a retry makes sense.
class ProviderError extends Error {
  constructor(provider, message, { status = 0, retryable = false, code = 'provider_error' } = {}) {
    super(`${provider}: ${message}`);
    this.provider = provider;
    this.status = status;
    this.retryable = retryable;
    this.code = code;
  }
}

module.exports = { AppError, ProviderError, badRequest, unauthorized, forbidden, notFound, conflict };
