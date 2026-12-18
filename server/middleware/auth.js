'use strict';
// JWT authentication and role checks (SDD 1.1: stateless REST secured with JSON Web Tokens).
const jwt = require('jsonwebtoken');
const { db } = require('../db');
const { getSecrets, jwtTtl } = require('../config');
const { unauthorized, forbidden } = require('../utils/errors');

function sign(user) {
  return jwt.sign({ sub: user.user_id, role: user.role }, getSecrets().jwtSecret, { expiresIn: jwtTtl, algorithm: 'HS256' });
}

async function authenticate(req, _res, next) {
  try {
    const header = req.get('authorization') || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) throw unauthorized();
    let payload;
    try { payload = jwt.verify(token, getSecrets().jwtSecret, { algorithms: ['HS256'] }); } catch { throw unauthorized('Your session has expired. Please sign in again.'); }
    const user = await db().one('SELECT user_id, name, email, role, is_active, notify_email, timezone, created_at, password_changed_at FROM users WHERE user_id = $1', [payload.sub]);
    if (!user || !user.is_active) throw unauthorized('This account is not active.');
    // a token issued before a password change is no longer accepted
    if (payload.iat * 1000 < new Date(user.password_changed_at).getTime() - 1000) throw unauthorized('Your session has expired. Please sign in again.');
    req.user = user;
    next();
  } catch (e) { next(e); }
}

const requireRole = (...roles) => (req, _res, next) => (roles.includes(req.user.role) ? next() : next(forbidden()));

module.exports = { sign, authenticate, requireRole };
