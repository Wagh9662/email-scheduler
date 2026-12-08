// Builds the web app: security first, then public routes, then routes that need a signed-in user.
const express = require('express');
const config = require('./config');
const db = require('./db');
const security = require('./middleware/security');

const authRoutes = require('./routes/auth.routes');
const passwordRoutes = require('./routes/password.routes');
const accountRoutes = require('./routes/account.routes');
const emailsRoutes = require('./routes/emails.routes');
const jobfinderRoutes = require('./routes/jobfinder.routes');
const templatesRoutes = require('./routes/templates.routes');
const documentsRoutes = require('./routes/documents.routes');
const hrContactsRoutes = require('./routes/hrContacts.routes');
const whatsappRoutes = require('./routes/whatsapp.routes');
const adminRoutes = require('./routes/admin.routes');

const HEALTH_DB_TIMEOUT_MS = 2000;

function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(security.httpsOnly);
  app.use(security.securityHeaders);
  app.use(security.cors);
  // Pages, the service worker and version.json are always re-checked, so a new release shows up at once;
  // css/js/icons may be cached because their links carry a version (?v=...).
  const ALWAYS_FRESH = /.(html|json|webmanifest)$|sw.js$/;
  app.use(express.static(config.PUBLIC_DIR, {
    index: 'index.html',
    maxAge: '1h',
    setHeaders: (res, filePath) => { if (ALWAYS_FRESH.test(filePath)) res.setHeader('Cache-Control', 'no-cache'); },
  }));
  app.use(express.json({ limit: '1mb' }));

  // Keeps free hosting awake (pinged by cron-job.org). No sign-in, no data.
  // Always answers 200 with ok:true (the cron only needs a quick reply); `db` shows whether MongoDB answers,
  // with a short timeout so a slow database cannot hold the ping.
  app.get('/health', async (req, res) => {
    let timer;
    const timeout = new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('timeout')), HEALTH_DB_TIMEOUT_MS); });
    const dbStatus = await Promise.race([db.ping(), timeout]).then(() => 'ok', () => 'down');
    clearTimeout(timer);
    res.json({ ok: true, db: dbStatus, time: new Date().toISOString() });
  });

  // Public: config, login, register, password reset (+ /me which checks the token itself).
  app.use('/api', authRoutes);
  app.use('/api', passwordRoutes); // forgot / reset password

  // Everything below needs a valid sign-in of an active user.
  app.use('/api', security.requireAuth, security.limits.api);
  app.use('/api/emails', emailsRoutes);
  app.use('/api/templates', templatesRoutes);
  app.use('/api/documents', documentsRoutes);
  app.use('/api/hr-contacts', hrContactsRoutes);
  app.use('/api/wa', whatsappRoutes);
  app.use('/api/jobfinder', jobfinderRoutes);
  app.use('/api/admin', security.requireAdmin, adminRoutes);
  app.use('/api', accountRoutes); // /settings, /account/password, /usage, /status

  app.use('/api', security.notFound);
  app.use(security.errorHandler);
  return app;
}

module.exports = { createApp };
