'use strict';
// Outgoing system email (owner alerts, password resets). Uses the SMTP provider when it is live;
// in sandbox mode the message is written to DATA_DIR/outbox as an .eml file instead of being sent.
const fs = require('fs');
const path = require('path');
const nodemailer = require('nodemailer');
const config = require('../config');
const providers = require('./providers');

async function send({ to, subject, text }) {
  const smtp = await providers.get('smtp');
  if (smtp.mode === 'live' && smtp.config.host) {
    const transport = nodemailer.createTransport({
      host: smtp.config.host,
      port: Number(smtp.config.port || 587),
      secure: Boolean(smtp.config.secure),
      auth: smtp.config.user ? { user: smtp.config.user, pass: smtp.secret || '' } : undefined,
    });
    const info = await transport.sendMail({ from: smtp.config.from || smtp.config.user, to, subject, text });
    return { channel: 'smtp', id: info.messageId };
  }
  const transport = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' });
  const info = await transport.sendMail({ from: 'AI Outbound Orchestrator <no-reply@aiobo.local>', to, subject, text });
  const dir = path.join(config.dataDir, 'outbox');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${subject.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}.eml`);
  fs.writeFileSync(file, info.message);
  return { channel: 'outbox', file };
}

async function slack(text) {
  const p = await providers.get('slack');
  if (p.mode === 'live' && p.secret) {
    const res = await fetch(p.secret, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
    if (!res.ok) throw new Error(`Slack webhook returned HTTP ${res.status}`);
    return { channel: 'slack' };
  }
  const dir = path.join(config.dataDir, 'outbox');
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, 'slack.log'), `${new Date().toISOString()} ${text}\n`);
  return { channel: 'slack-outbox' };
}

module.exports = { send, slack };
