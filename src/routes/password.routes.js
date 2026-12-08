// Forgot password: ask for a reset link by email, then set a new password with it. Public (no sign-in).
// Every request for a link gets the same answer, so the form cannot be used to find out who has an account.
const express = require('express');
const auth = require('../auth');
const mailer = require('../services/mailer');
const { limits, linkOrigin } = require('../middleware/security');
const { str, escapeHtml } = require('../lib/validate');

const router = express.Router();
const GENERIC_ANSWER = 'If an account exists for this email, a reset link was sent. Check your inbox (and spam folder).';

function resetEmail(user, link) {
  const name = user.name || 'there';
  const minutes = auth.RESET_TOKEN_MINUTES;
  return {
    to: user.email,
    subject: 'Reset your Email Scheduler password',
    text: `Hi ${name},\n\nSomeone (hopefully you) asked to reset the password of your Email Scheduler account.\n`
      + `Open this link within ${minutes} minutes to choose a new password:\n\n${link}\n\n`
      + 'The link works once. If you did not ask for this, ignore this email: your password stays the same.\n',
    html: `<p>Hi ${escapeHtml(name)},</p>`
      + '<p>Someone (hopefully you) asked to reset the password of your Email Scheduler account.</p>'
      + `<p><a href="${escapeHtml(link)}">Choose a new password</a> (the link works once, for ${minutes} minutes).</p>`
      + '<p>If you did not ask for this, ignore this email: your password stays the same.</p>',
  };
}

router.post('/password/forgot', limits.resetByIp, limits.resetByEmail, async (req, res, next) => {
  try {
    const reset = await auth.createPasswordReset(str((req.body || {}).email, 254));
    if (reset) {
      const link = `${linkOrigin(req)}/?reset=${encodeURIComponent(reset.token)}`;
      // Not awaited: waiting for the mail server would make known addresses answer slower than unknown ones.
      mailer.sendSystemMail(resetEmail(reset.user, link))
        .catch((error) => console.error('[password reset] mail not sent:', error.message));
    }
    res.json({ ok: true, message: GENERIC_ANSWER });
  } catch (error) {
    next(error);
  }
});

router.post('/password/reset', limits.login, async (req, res) => {
  const body = req.body || {};
  try {
    const user = await auth.resetPassword(str(body.token, 100), str(body.newPassword, 300));
    res.json({ token: auth.makeToken(user), user: auth.publicUser(user) });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

module.exports = router;
