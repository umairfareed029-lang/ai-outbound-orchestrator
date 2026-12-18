'use strict';
const path = require('path');
// Entry point: opens the database, applies migrations, starts the job runner and the web server.
const config = require('./config');
const dbm = require('./db');
const { createApp } = require('./app');
const jobs = require('./services/jobQueue');
const maintenance = require('./services/maintenance');

async function start() {
  const db = await dbm.init();
  await jobs.recover();
  const app = createApp();
  const server = app.listen(config.port, config.host);
  try {
    await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  } catch (e) {
    if (e.code === 'EADDRINUSE') {
      console.error(`Port ${config.port} is already in use. Is AI Outbound Orchestrator already running? Open http://localhost:${config.port}`);
      console.error('To use another port start it with PORT=4001.');
      await dbm.close();
      process.exit(1);
    }
    throw e;
  }
  if (config.seedDemo && Number(await db.value('SELECT count(*) FROM users')) === 0) {
    app.locals.ready = false;
    console.log('First start: loading demo data (this takes under a minute)...');
    await require('../scripts/seed-demo').seed({ quiet: true, baseUrl: `http://127.0.0.1:${config.port}` });
    console.log('Demo data loaded. Sign in as admin@aiobo.test / Admin@2026 or owner@aiobo.test / Owner@2026');
  }
  app.locals.ready = true;
  jobs.start();
  maintenance.start();
  console.log(`AI Outbound Orchestrator ${config.appVersion} running at http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}`);
  console.log(`Database: ${db.kind === 'pglite' ? `embedded PostgreSQL (PGlite) in ${path.join(config.dataDir, 'pgdata')}` : 'PostgreSQL server'}`);
  const shutdown = async () => {
    console.log('Shutting down...');
    server.close();
    maintenance.stop();
    await jobs.stop();
    await dbm.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  return server;
}

if (require.main === module) {
  start().catch((e) => { console.error('Failed to start:', e); process.exit(1); });
}

module.exports = { start };
