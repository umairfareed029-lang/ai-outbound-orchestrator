'use strict';
// REST API, versioned under /api/v1 (SDD 1.6).
const express = require('express');
const multer = require('multer');
const { rateLimit } = require('express-rate-limit');
const { authenticate, requireRole } = require('../middleware/auth');
const { wrap } = require('../middleware/errors');
const auth = require('../controllers/auth');
const users = require('../controllers/users');
const campaigns = require('../controllers/campaigns');
const replies = require('../controllers/replies');
const admin = require('../controllers/admin');
const webhooks = require('../controllers/webhooks');
const config = require('../config');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });
const loginLimiter = rateLimit({ windowMs: 15 * 60000, limit: Number(process.env.LOGIN_RATE_LIMIT || 20), standardHeaders: true, legacyHeaders: false, message: { error: { code: 'rate_limited', message: 'Too many attempts. Try again in 15 minutes.' } } });
const adminOnly = requireRole('admin');

router.get('/health', (req, res) => (req.app.locals.ready === false ? res.status(503).json({ ok: false, starting: true }) : res.json({ ok: true, version: config.appVersion })));

// public
router.get('/setup/status', wrap(auth.setupStatus));
router.post('/setup', loginLimiter, wrap(auth.setup));
router.post('/auth/login', loginLimiter, wrap(auth.login));
router.post('/auth/forgot', loginLimiter, wrap(auth.forgot));
router.post('/auth/reset', loginLimiter, wrap(auth.reset));
router.post('/webhooks/instantly', wrap(webhooks.instantly));
router.post('/webhooks/replies', wrap(webhooks.instantly)); // SDD name for the same endpoint

// everything below requires a signed-in user
router.use(authenticate);
router.get('/auth/me', wrap(auth.me));
router.post('/auth/change-password', wrap(auth.changePassword));
router.patch('/profile', wrap(auth.updateProfile));
router.get('/overview', wrap(replies.overview));

router.get('/campaigns', wrap(campaigns.list));
router.post('/campaigns', wrap(campaigns.create));
router.get('/icp-templates', wrap(campaigns.icpTemplates));
router.get('/campaigns/:id', wrap(campaigns.get));
router.patch('/campaigns/:id', wrap(campaigns.update));
router.delete('/campaigns/:id', wrap(campaigns.remove));
router.post('/campaigns/:id/analyze', wrap(campaigns.analyze));
router.post('/campaigns/:id/launch', wrap(campaigns.launch));
router.post('/campaigns/:id/start-sending', wrap(campaigns.startSending));
router.post('/campaigns/:id/pause', wrap(campaigns.pause));
router.post('/campaigns/:id/resume', wrap(campaigns.resume));
router.get('/campaigns/:id/metrics', wrap(campaigns.metrics));
router.get('/campaigns/:id/dashboard', wrap(campaigns.dashboard));
router.get('/campaigns/:id/allocation', wrap(campaigns.allocation));
router.get('/campaigns/:id/leads', wrap(campaigns.leads));
router.get('/campaigns/:id/leads/export.csv', wrap(campaigns.exportLeads));
router.post('/campaigns/:id/leads/import', upload.single('file'), wrap(campaigns.importLeads));
router.get('/campaigns/:id/sequences', wrap(campaigns.sequences));
router.post('/campaigns/:id/sequences/approve', wrap(campaigns.approve));
router.patch('/sequences/:seqId', wrap(campaigns.updateSequence));
router.get('/campaigns/:id/jobs', wrap(campaigns.jobs));
router.post('/jobs/:jobId/retry', wrap(campaigns.retryJob));
router.get('/campaigns/:id/audit', wrap(campaigns.audit));
router.get('/leads', wrap(campaigns.allLeads));
router.get('/leads/:leadId', wrap(campaigns.lead));

router.get('/replies', wrap(replies.list));
router.get('/replies/:id', wrap(replies.get));
router.post('/replies/:id/approve', wrap(replies.approve));
router.post('/replies/:id/not-interested', wrap(replies.notInterested));
router.post('/replies/:id/label', wrap(replies.label));

router.get('/inboxes', wrap(admin.inboxes));
router.post('/inboxes', adminOnly, wrap(admin.createInboxes));
router.patch('/inboxes/:id', adminOnly, wrap(admin.updateInbox));
router.delete('/inboxes/:id', adminOnly, wrap(admin.deleteInbox));

router.get('/notifications', wrap(admin.notifications));
router.post('/notifications/read-all', wrap(admin.readAll));
router.post('/notifications/:id/read', wrap(admin.readNotification));

router.post('/sandbox/advance-day', wrap(admin.advanceDay));
router.get('/providers/status', wrap(admin.providerStatus));

// administration
router.get('/users', adminOnly, wrap(users.list));
router.post('/users', adminOnly, wrap(users.create));
router.patch('/users/:id', adminOnly, wrap(users.update));
router.get('/providers', adminOnly, wrap(admin.providers));
router.post('/providers/connect', adminOnly, wrap(admin.connect));
router.post('/providers/:name/test', adminOnly, wrap(admin.testProvider));
router.get('/settings', wrap(admin.getSettings));
router.patch('/settings', adminOnly, wrap(admin.updateSettings));
router.get('/compliance/suppression', adminOnly, wrap(admin.suppression));
router.post('/compliance/suppression', adminOnly, wrap(admin.addSuppression));
router.post('/compliance/erase', adminOnly, wrap(admin.erase));
router.post('/compliance/retention', adminOnly, wrap(admin.retention));

router.use((_req, res) => res.status(404).json({ error: { code: 'not_found', message: 'No such API endpoint.' } }));

module.exports = router;
