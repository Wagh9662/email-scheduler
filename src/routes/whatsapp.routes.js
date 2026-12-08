// WhatsApp linking for the signed-in user (each user links their own number).
const express = require('express');
const wa = require('../services/whatsapp');
const { limits } = require('../middleware/security');
const { str } = require('../lib/validate');

const router = express.Router();

router.get('/status', (req, res) => res.json(wa.getStatus(req.user.id)));

// Express 4 does not catch errors of async handlers, so they are passed on to the error handler by hand.
router.post('/connect', limits.waLink, async (req, res, next) => {
  try {
    await wa.start(req.user.id);
    res.json(wa.getStatus(req.user.id));
  } catch (error) {
    next(error);
  }
});

router.post('/pair', limits.waLink, async (req, res) => {
  try {
    res.json(await wa.pairingCode(req.user.id, str((req.body || {}).phone, 30)));
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

router.post('/logout', async (req, res, next) => {
  try {
    await wa.logout(req.user.id);
    res.json(wa.getStatus(req.user.id));
  } catch (error) {
    next(error);
  }
});

module.exports = router;
