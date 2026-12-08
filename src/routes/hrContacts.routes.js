// HR contacts of the signed-in user: list (search + pages), add or confirm one, delete.
const express = require('express');
const hrContacts = require('../services/hrContacts');
const { safeId, str } = require('../lib/validate');

const router = express.Router();

router.get('/', (req, res) => {
  res.json(hrContacts.list(req.user.id, { search: str(req.query.search, 80), page: req.query.page, pageSize: req.query.pageSize }));
});

// Saves a contact typed by the user (source 'manual', preferred over learned ones).
router.post('/', async (req, res, next) => {
  try {
    const result = await hrContacts.add(req.user.id, req.body || {});
    if (result.error) return res.status(400).json(result.error);
    res.status(result.existed ? 200 : 201).json({ ...hrContacts.publicContact(result.contact), existed: result.existed });
  } catch (error) {
    next(error);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    const id = safeId(req.params.id);
    if (!id || !(await hrContacts.remove(req.user.id, id))) return res.status(404).json({ error: 'Contact not found.' });
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
