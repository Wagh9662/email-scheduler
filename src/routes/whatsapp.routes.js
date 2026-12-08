// WhatsApp linking for the signed-in user (each user links their own number).
const express = require('express');
const wa = require('../services/whatsapp');
const { limits } = require('../middleware/security');
const { str } = require('../lib/validate');

const router = express.Router();

router.get('/status', (req, res) => res.json(wa.getStatus(req.user.id)));

router.post('/connect', limits.waLink, async (req, res) => {
  await wa.start(req.user.id);
  res.json(wa.getStatus(req.user.id));
});

router.post('/pair', limits.waLink, async (req, res) => {
  try {
    res.json(await wa.pairingCode(req.user.id, str((req.body || {}).phone, 30)));
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

router.post('/logout', async (req, res) => {
  await wa.logout(req.user.id);
  res.json(wa.getStatus(req.user.id));
});

module.exports = router;
