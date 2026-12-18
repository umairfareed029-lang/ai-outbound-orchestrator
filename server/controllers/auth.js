'use strict';
const bcrypt = require('bcryptjs');
const { db } = require('../db');
const config = require('../config');
const v = require('../utils/validate');
const { sign } = require('../middleware/auth');
const { unauthorized, conflict, badRequest } = require('../utils/errors');
const { sha256, randomToken } = require('../utils/crypto');
const mailer = require('../services/mailer');
const audit = require('../services/audit');

const publicUser = (u) => ({ user_id: u.user_id, name: u.name, email: u.email, role: u.role, notify_email: u.notify_email, timezone: u.timezone, created_at: u.created_at });

// Same response time whether or not the email exists, so accounts cannot be discovered.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password-1', 10);

exports.login = async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  if (!email || !password) throw unauthorized('Enter your email and password.');
  const user = await db().one('SELECT * FROM users WHERE email = $1', [email]);
  const ok = await bcrypt.compare(password, user ? user.password : DUMMY_HASH);
  if (!user || !ok || !user.is_active) throw unauthorized('The email or password is incorrect.');
  await db().query('UPDATE users SET last_login_at = now() WHERE user_id = $1', [user.user_id]);
  res.json({ token: sign(user), user: publicUser(user) });
};

exports.me = async (req, res) => res.json({ user: publicUser(req.user) });

exports.setupStatus = async (_req, res) => {
  const n = Number(await db().value('SELECT count(*) FROM users'));
  res.json({ needsSetup: n === 0, version: config.appVersion });
};

// First run only: creates the first administrator account.
exports.setup = async (req, res) => {
  const n = Number(await db().value('SELECT count(*) FROM users'));
  if (n > 0) throw conflict('Setup has already been completed.');
  const name = v.str(req.body.name, 'Name', { required: true, max: 100 });
  const email = v.email(req.body.email);
  const password = v.password(req.body.password);
  const hash = await bcrypt.hash(password, config.bcryptRounds);
  const user = await db().one(`INSERT INTO users(name, email, password, role) VALUES ($1,$2,$3,'admin') RETURNING *`, [name, email, hash]);
  await audit.log({ entityType: 'user', entityId: user.user_id, action: 'setup', prompt: 'First administrator created', response: email, actorId: user.user_id });
  res.status(201).json({ token: sign(user), user: publicUser(user) });
};

exports.forgot = async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const user = email ? await db().one('SELECT * FROM users WHERE email = $1 AND is_active', [email]) : null;
  if (user) {
    const token = randomToken(32);
    await db().query(`INSERT INTO password_resets(token_hash, user_id, expires_at) VALUES ($1,$2, now() + interval '30 minutes')`, [sha256(token), user.user_id]);
    const base = `${req.protocol}://${req.get('host')}`;
    const sent = await mailer.send({
      to: user.email,
      subject: 'Reset your AI Outbound Orchestrator password',
      text: `Hi ${user.name},\n\nUse this link within 30 minutes to choose a new password:\n${base}/reset-password?token=${token}\n\nIf you did not ask for this, ignore this email.`,
    });
    if (sent.channel === 'outbox' && !config.quiet) console.log(`[mail] Password reset email written to ${sent.file}`);
  }
  res.json({ ok: true, message: 'If that email belongs to an account, a reset link has been sent.' });
};

exports.reset = async (req, res) => {
  const token = String(req.body.token || '');
  const password = v.password(req.body.password);
  const row = token ? await db().one(`SELECT * FROM password_resets WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()`, [sha256(token)]) : null;
  if (!row) throw badRequest('This reset link is invalid or has expired. Request a new one.');
  const hash = await bcrypt.hash(password, config.bcryptRounds);
  await db().tx(async (tx) => {
    await tx.query('UPDATE users SET password = $2, password_changed_at = now(), updated_at = now() WHERE user_id = $1', [row.user_id, hash]);
    await tx.query('UPDATE password_resets SET used_at = now() WHERE token_hash = $1', [row.token_hash]);
  });
  await audit.log({ entityType: 'user', entityId: row.user_id, action: 'password_reset', prompt: 'Reset link used', response: 'Password changed' });
  res.json({ ok: true });
};

exports.changePassword = async (req, res) => {
  const user = await db().one('SELECT * FROM users WHERE user_id = $1', [req.user.user_id]);
  if (!(await bcrypt.compare(String(req.body.current || ''), user.password))) throw badRequest('Your current password is incorrect.');
  const next = v.password(req.body.next);
  const hash = await bcrypt.hash(next, config.bcryptRounds);
  await db().query('UPDATE users SET password = $2, password_changed_at = now(), updated_at = now() WHERE user_id = $1', [user.user_id, hash]);
  const fresh = await db().one('SELECT * FROM users WHERE user_id = $1', [user.user_id]);
  res.json({ ok: true, token: sign(fresh) });
};

exports.updateProfile = async (req, res) => {
  const name = v.str(req.body.name, 'Name', { required: true, max: 100 });
  const timezone = v.timeZone(req.body.timezone || req.user.timezone);
  const notify = req.body.notify_email === undefined ? req.user.notify_email : Boolean(req.body.notify_email);
  const u = await db().one('UPDATE users SET name = $2, timezone = $3, notify_email = $4, updated_at = now() WHERE user_id = $1 RETURNING *', [req.user.user_id, name, timezone, notify]);
  res.json({ user: publicUser(u) });
};

exports.publicUser = publicUser;
