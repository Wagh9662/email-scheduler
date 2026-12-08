// Things about the signed-in user's own account: email settings, password, usage, connection status.
const express = require('express');
const db = require('../db');
const auth = require('../auth');
const mailer = require('../services/mailer');
const wa = require('../services/whatsapp');
const { limits } = require('../middleware/security');
const { str, isValidEmail } = require('../lib/validate');

const router = express.Router();

// ---------- email configuration ----------
router.get('/settings', (req, res) => res.json(mailer.publicSettings(req.user)));

router.put('/settings', async (req, res, next) => {
  try {
    const body = req.body || {};
    const mode = body.mode === 'default' ? 'default' : 'custom';
    if (mode === 'default' && !mailer.canUseShared(req.user)) {
      return res.status(403).json({ field: 'mode', error: 'Only the admin can allow the default email address. Use your own SMTP.' });
    }
    const previous = mailer.settingsOf(req.user.id);
    const record = { ...previous, id: req.user.id, userId: req.user.id, mode, updatedAt: new Date().toISOString() };
    const dailyLimit = parseInt(body.dailyLimit, 10);
    if (Number.isFinite(dailyLimit)) record.dailyLimit = Math.min(Math.max(dailyLimit, 1), 2000);
    if (mode === 'custom') {
      let smtp;
      try {
        smtp = mailer.cleanSmtpInput(body.smtp, previous.smtp);
      } catch (error) {
        return res.status(400).json({ field: 'smtp', error: error.message });
      }
      const { pass, ...rest } = smtp;
      record.smtp = { ...rest, passEnc: auth.encrypt(pass) };
    }
    await db.put(db.C.USER_SETTINGS, record);
    mailer.forgetTransport(req.user.id);
    res.json(mailer.publicSettings(req.user));
  } catch (error) {
    next(error);
  }
});

router.post('/settings/test', limits.smtpTest, async (req, res) => {
  const body = req.body || {};
  try {
    const smtp = mailer.cleanSmtpInput(body.smtp, mailer.settingsOf(req.user.id).smtp);
    const ownAddress = isValidEmail(req.user.email) ? req.user.email : smtp.fromEmail;
    const sendTo = body.sendTest ? ownAddress : null;
    await mailer.testSmtp(smtp, sendTo);
    res.json({ ok: true, message: sendTo ? `Connected. A test email was sent to ${sendTo}.` : 'Connected successfully.' });
  } catch (error) {
    const { field, message } = mailer.explainSmtpError(error, body.smtp);
    res.status(400).json({ error: message, field });
  }
});

// ---------- invite friends: this user's own link and the people who joined with it ----------
router.get('/invite', async (req, res, next) => {
  try {
    const code = await auth.inviteCodeFor(req.user);
    const people = auth.invitedBy(req.user.id).map((user) => ({ name: user.name, createdAt: user.createdAt, active: user.active !== false }));
    res.json({ code, people });
  } catch (error) {
    next(error);
  }
});

// ---------- password (own account only; the admin cannot change other people's passwords) ----------
router.post('/account/password', limits.login, async (req, res) => {
  const body = req.body || {};
  try {
    await auth.changeOwnPassword(req.user, str(body.currentPassword, 200), str(body.newPassword, 200));
    res.json({ ok: true, token: auth.makeToken(auth.getUser(req.user.id)) });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// ---------- usage + status ----------
router.get('/usage', async (req, res, next) => {
  try {
    const waStatus = wa.getStatus(req.user.id);
    res.json({
      email: await mailer.usageFor(req.user),
      whatsapp: { sentToday: waStatus.sentToday, dailyLimit: waStatus.dailyLimit, remaining: waStatus.remainingToday },
    });
  } catch (error) {
    next(error);
  }
});

router.get('/status', async (req, res) => {
  if (!mailer.publicSettings(req.user).configured) return res.json({ smtp: 'not_configured', error: 'Email is not set up yet.' });
  try {
    res.json({ smtp: 'ok', from: await mailer.verifyFor(req.user) });
  } catch (error) {
    res.json({ smtp: 'error', error: error.message });
  }
});

module.exports = router;
