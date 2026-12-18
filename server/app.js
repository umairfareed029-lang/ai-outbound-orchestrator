'use strict';
// Express application: security headers, JSON API, demo websites and the built React console.
const path = require('path');
const fs = require('fs');
const express = require('express');
const helmet = require('helmet');
const config = require('./config');
const routes = require('./routes');
const { errorHandler } = require('./middleware/errors');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"], fontSrc: ["'self'", 'data:'], objectSrc: ["'none'"], frameAncestors: ["'none'"], upgradeInsecureRequests: null,
      },
    },
    crossOriginEmbedderPolicy: false,
    hsts: false, // the console normally runs on http://localhost
  }));
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/v1', routes);
  app.use('/demo-sites', express.static(path.join(config.ROOT, 'public', 'demo-sites'), { extensions: ['html'] }));
  app.use('/demo-sites', (_req, res) => res.status(404).type('text').send('Demo page not found'));
  const dist = path.join(config.ROOT, 'client', 'dist');
  if (fs.existsSync(dist)) {
    app.use(express.static(dist, { index: false, maxAge: '1h' }));
    app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  } else {
    app.get('/', (_req, res) => res.type('text').send('AI Outbound Orchestrator API is running. Build the console with "npm run build".'));
  }
  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
