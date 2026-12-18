'use strict';
const bcrypt = require('bcryptjs');
const { db } = require('../db');
const config = require('../config');
const v = require('../utils/validate');
const { conflict, notFound, badRequest } = require('../utils/errors');
const audit = require('../services/audit');
const { publicUser } = require('./auth');

exports.list = async (_req, res) => {
  const rows = await db().query(`SELECT u.*, (SELECT count(*)::int FROM campaigns c WHERE c.owner_id = u.user_id) AS campaigns FROM users u ORDER BY u.created_at`);
  res.json({ users: rows.map((u) => ({ ...publicUser(u), is_active: u.is_active, last_login_at: u.last_login_at, campaigns: u.campaigns })) });
};

exports.create = async (req, res) => {
  const name = v.str(req.body.name, 'Name', { required: true, max: 100 });
  const email = v.email(req.body.email);
  const role = v.oneOf(req.body.role, 'Role', ['owner', 'admin']);
  const password = v.password(req.body.password);
  if (await db().one('SELECT 1 FROM users WHERE email = $1', [email])) throw conflict('A user with this email already exists.');
  const hash = await bcrypt.hash(password, config.bcryptRounds);
  const u = await db().one('INSERT INTO users(name, email, password, role) VALUES ($1,$2,$3,$4) RETURNING *', [name, email, hash, role]);
  await audit.log({ entityType: 'user', entityId: u.user_id, action: 'user_created', prompt: `Role ${role}`, response: email, actorId: req.user.user_id });
  res.status(201).json({ user: publicUser(u) });
};

exports.update = async (req, res) => {
  const id = v.uuid(req.params.id, 'user id');
  const u = await db().one('SELECT * FROM users WHERE user_id = $1', [id]);
  if (!u) throw notFound('User');
  const role = req.body.role === undefined ? u.role : v.oneOf(req.body.role, 'Role', ['owner', 'admin']);
  const active = req.body.is_active === undefined ? u.is_active : Boolean(req.body.is_active);
  const name = req.body.name === undefined ? u.name : v.str(req.body.name, 'Name', { required: true, max: 100 });
  if (id === req.user.user_id && (role !== 'admin' || !active)) throw badRequest('You cannot remove your own administrator access.');
  if (u.role === 'admin' && (role !== 'admin' || !active)) {
    const admins = Number(await db().value(`SELECT count(*) FROM users WHERE role = 'admin' AND is_active AND user_id <> $1`, [id]));
    if (!admins) throw badRequest('At least one active administrator is required.');
  }
  const out = await db().one('UPDATE users SET role = $2, is_active = $3, name = $4, updated_at = now() WHERE user_id = $1 RETURNING *', [id, role, active, name]);
  await audit.log({ entityType: 'user', entityId: id, action: 'user_updated', prompt: `role ${u.role}->${role}, active ${u.is_active}->${active}`, response: out.email, actorId: req.user.user_id });
  res.json({ user: { ...publicUser(out), is_active: out.is_active } });
};
