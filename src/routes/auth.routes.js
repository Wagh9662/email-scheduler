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
    authEnabled: true, registrationOpen: true, // sign-up always needs a valid invite (shared code or someone's personal link)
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

// Who invited you: shown on the sign-up form opened from an invite link. Reveals only the inviter's name.
router.get('/invite/:code', limits.inviteLookup, (req, res) => {
  const inviter = auth.findInviter(req.params.code);
  if (!inviter) return res.status(404).json({ error: 'This invite link is not valid any more. Ask for a new one.' });
  res.json({ inviter: inviter.name || 'A user' });
});

// Which account an invite belongs to: someone's personal code, or the shared INVITE_CODE (counted as the admin's).
function inviterIdFor(code) {
  const inviter = auth.findInviter(code);
  if (inviter) return inviter.id;
  if (config.INVITE_CODE && auth.sameText(str(code, 100).trim(), config.INVITE_CODE)) return auth.ADMIN_ID;
  return null;
}

router.post('/register', limits.register, async (req, res) => {
  const b = req.body || {};
  const inviterId = inviterIdFor(b.invite);
  if (!inviterId) return res.status(403).json({ field: 'invite', error: 'Invalid invite code.' });
  try {
    const user = await auth.register({ name: str(b.name, 100), email: str(b.email, 300), password: str(b.password, 300), invitedBy: inviterId });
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
