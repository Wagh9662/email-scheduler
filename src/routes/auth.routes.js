const express = require('express');
const config = require('../config');
const auth = require('../auth');
const mailer = require('../services/mailer');
const wa = require('../services/whatsapp');
const { limits, requireAuth } = require('../middleware/security');
const { str } = require('../lib/validate');

const router = express.Router();

// Public settings the login page needs.
router.get('/config', (req, res) => {
  res.json({
    authEnabled: true, registrationOpen: !!config.INVITE_CODE,
    maxFiles: config.MAX_FILES, maxTotalMB: config.MAX_TOTAL_MB, maxRecipients: config.MAX_RECIPIENTS,
    maxTogether: config.MAX_TOGETHER, waMaxPerJob: config.WA_MAX_PER_JOB, waDailyLimit: wa.DAILY_LIMIT,
    waDefaultCountryCode: process.env.WA_DEFAULT_COUNTRY_CODE || '91',
    passwordRules: auth.PASSWORD_RULES.map(({ id, label }) => ({ id, label })),
    smtpBlockedPorts: config.SMTP_BLOCKED_PORTS,
  });
});

router.post('/login', limits.login, async (req, res) => {
  const b = req.body || {};
  try {
    const user = await auth.login(str(b.username || b.email, 254), str(b.password, 200));
    res.json({ token: auth.makeToken(user), user: auth.publicUser(user) });
  } catch (e) {
    res.status(401).json({ error: e.message || 'Wrong email or password.' });
  }
});

router.post('/register', limits.register, async (req, res) => {
  if (!config.INVITE_CODE) return res.status(403).json({ error: 'Registration is closed. Ask the admin for access.' });
  const b = req.body || {};
  if (!auth.sameText(str(b.invite, 100).trim(), config.INVITE_CODE)) return res.status(403).json({ field: 'invite', error: 'Invalid invite code.' });
  try {
    const user = await auth.register({ name: str(b.name, 100), email: str(b.email, 300), password: str(b.password, 300) });
    res.status(201).json({ token: auth.makeToken(user), user: auth.publicUser(user) });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

router.get('/me', requireAuth, (req, res) => {
  const s = mailer.publicSettings(req.user);
  res.json({ user: auth.publicUser(req.user), emailConfigured: s.configured, ...mailer.sendersFor(req.user) });
});

module.exports = router;
