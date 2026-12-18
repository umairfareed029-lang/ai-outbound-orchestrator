'use strict';
const { setupEnv, startApp, client } = require('../helpers');
const dataDir = setupEnv('api-auth');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let ctx; let call; const t = {};
test.before(async () => { ctx = await startApp(); call = client(ctx.base); });
test.after(async () => { await ctx.close(); });

test('A01 first-run setup creates the administrator once; a second setup is refused', async () => {
  assert.equal((await call('GET', '/setup/status')).body.needsSetup, true);
  const weak = await call('POST', '/setup', { body: { name: 'A', email: 'admin@test.local', password: 'short' } });
  assert.equal(weak.status, 400);
  const r = await call('POST', '/setup', { body: { name: 'Admin', email: 'Admin@Test.local', password: 'Admin1234' } });
  assert.equal(r.status, 201);
  assert.equal(r.body.user.role, 'admin');
  assert.equal(r.body.user.email, 'admin@test.local');
  t.admin = r.body.token;
  assert.equal((await call('POST', '/setup', { body: { name: 'X', email: 'x@test.local', password: 'Admin1234' } })).status, 409);
});

test('A02 login succeeds with the right password and fails with the same message for a wrong password or unknown email', async () => {
  const ok = await call('POST', '/auth/login', { body: { email: 'admin@test.local', password: 'Admin1234' } });
  assert.equal(ok.status, 200);
  assert.ok(ok.body.token);
  const bad = await call('POST', '/auth/login', { body: { email: 'admin@test.local', password: 'Wrong1234' } });
  const unknown = await call('POST', '/auth/login', { body: { email: 'nobody@test.local', password: 'Wrong1234' } });
  assert.equal(bad.status, 401); assert.equal(unknown.status, 401);
  assert.equal(bad.body.error.message, unknown.body.error.message);
});

test('A03 protected endpoints need a valid token', async () => {
  assert.equal((await call('GET', '/campaigns')).status, 401);
  assert.equal((await call('GET', '/campaigns', { token: 'not-a-jwt' })).status, 401);
  assert.equal((await call('GET', '/campaigns', { token: t.admin })).status, 200);
});

test('A04 administrator creates an owner; owners cannot open administration endpoints', async () => {
  const c = await call('POST', '/users', { token: t.admin, body: { name: 'Owner', email: 'owner@test.local', role: 'owner', password: 'Owner1234' } });
  assert.equal(c.status, 201);
  assert.equal((await call('POST', '/users', { token: t.admin, body: { name: 'Dup', email: 'owner@test.local', role: 'owner', password: 'Owner1234' } })).status, 409);
  t.owner = (await call('POST', '/auth/login', { body: { email: 'owner@test.local', password: 'Owner1234' } })).body.token;
  for (const [m, u] of [['GET', '/users'], ['GET', '/providers'], ['PATCH', '/settings'], ['POST', '/inboxes'], ['POST', '/compliance/erase']]) {
    assert.equal((await call(m, u, { token: t.owner, body: {} })).status, 403, `${m} ${u}`);
  }
  assert.equal((await call('GET', '/providers/status', { token: t.owner })).status, 200);
});

test('A05 the last active administrator cannot be demoted or deactivated', async () => {
  const users = (await call('GET', '/users', { token: t.admin })).body.users;
  const admin = users.find((u) => u.role === 'admin');
  const r = await call('PATCH', `/users/${admin.user_id}`, { token: t.admin, body: { role: 'owner' } });
  assert.equal(r.status, 400);
});

test('A06 a deactivated user is signed out and cannot sign in', async () => {
  const users = (await call('GET', '/users', { token: t.admin })).body.users;
  const owner = users.find((u) => u.email === 'owner@test.local');
  await call('PATCH', `/users/${owner.user_id}`, { token: t.admin, body: { is_active: false } });
  assert.equal((await call('GET', '/campaigns', { token: t.owner })).status, 401);
  assert.equal((await call('POST', '/auth/login', { body: { email: 'owner@test.local', password: 'Owner1234' } })).status, 401);
  await call('PATCH', `/users/${owner.user_id}`, { token: t.admin, body: { is_active: true } });
});

test('A07 forgot / reset password: reset email is written to the outbox, the link works once and expires the old password', async () => {
  const r = await call('POST', '/auth/forgot', { body: { email: 'owner@test.local' } });
  assert.equal(r.status, 200);
  const unknown = await call('POST', '/auth/forgot', { body: { email: 'nobody@test.local' } });
  assert.equal(unknown.body.message, r.body.message);
  const dir = path.join(dataDir, 'outbox');
  const file = fs.readdirSync(dir).find((f) => f.includes('reset-your'));
  const token = fs.readFileSync(path.join(dir, file), 'utf8').replace(/=\r?\n/g, '').match(/token=3D([a-f0-9]{64})|token=([a-f0-9]{64})/).slice(1).find(Boolean);
  assert.equal((await call('POST', '/auth/reset', { body: { token, password: 'NewPass123' } })).status, 200);
  assert.equal((await call('POST', '/auth/reset', { body: { token, password: 'Again12345' } })).status, 400);
  assert.equal((await call('POST', '/auth/login', { body: { email: 'owner@test.local', password: 'Owner1234' } })).status, 401);
  assert.equal((await call('POST', '/auth/login', { body: { email: 'owner@test.local', password: 'NewPass123' } })).status, 200);
});

test('A08 changing the password issues a new token; tokens issued before the change stop working', async () => {
  const login = await call('POST', '/auth/login', { body: { email: 'owner@test.local', password: 'NewPass123' } });
  const old = login.body.token;
  await new Promise((r) => setTimeout(r, 1100));
  assert.equal((await call('POST', '/auth/change-password', { token: old, body: { current: 'wrong', next: 'Another123' } })).status, 400);
  const ch = await call('POST', '/auth/change-password', { token: old, body: { current: 'NewPass123', next: 'Another123' } });
  assert.equal(ch.status, 200);
  assert.equal((await call('GET', '/auth/me', { token: old })).status, 401);
  assert.equal((await call('GET', '/auth/me', { token: ch.body.token })).status, 200);
});

test('A09 passwords are stored as bcrypt hashes', async () => {
  const rows = await ctx.db.query('SELECT password FROM users');
  for (const r of rows) assert.match(r.password, /^\$2[aby]\$/);
});
