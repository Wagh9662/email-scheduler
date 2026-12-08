// Saved templates (named email lists + optional subject/message/job details) of the signed-in user.
const express = require('express');
const crypto = require('crypto');
const config = require('../config');
const db = require('../db');
const documents = require('../services/documents');
const { isValidEmail, parseList, short, str } = require('../lib/validate');

const router = express.Router();
const JOB_FIELDS = ['name', 'role', 'exp', 'skills', 'qualification', 'company', 'notice', 'phone', 'link', 'tone'];

const uniqueEmails = (value) => [...new Set((Array.isArray(value) ? value : parseList(value)).map((item) => String(item).trim().toLowerCase()).filter(Boolean))];

function cleanJob(job) {
  if (!job || typeof job !== 'object') return null;
  const cleaned = Object.fromEntries(JOB_FIELDS.map((field) => [field, str(job[field], 300)]));
  return cleaned.name || cleaned.role || cleaned.skills ? cleaned : null;
}

function cleanTemplate(input, index, userId, existingIds) {
  const label = `Template ${index + 1}`;
  if (!input || typeof input !== 'object') throw new Error(`${label} is not valid.`);
  const name = str(input.name, 61).trim();
  if (!name) throw new Error(`${label}: name is required.`);
  if (name.length > 60) throw new Error(`"${name}": name is too long (max 60).`);
  const to = uniqueEmails(input.to);
  const cc = uniqueEmails(input.cc).filter((email) => !to.includes(email));
  const bcc = uniqueEmails(input.bcc).filter((email) => !to.includes(email) && !cc.includes(email));
  const invalid = [...to, ...cc, ...bcc].filter((email) => !isValidEmail(email));
  if (invalid.length) throw new Error(`"${name}": invalid email ${short(invalid, 3)}`);
  if (to.length + cc.length + bcc.length > config.MAX_RECIPIENTS) throw new Error(`"${name}": more than ${config.MAX_RECIPIENTS} recipients.`);
  // Saved documents to attach when the template is used: only the user's own (max 3). Ids of documents
  // deleted meanwhile are dropped quietly; another user's id is refused.
  const docIds = documents.parseIds(input.documentIds);
  if (!docIds) throw new Error(`"${name}": invalid document list.`);
  const chosenDocs = documents.ownedDocuments(userId, docIds.filter((id) => db.get(db.C.DOCUMENTS, id)));
  if (chosenDocs.error) throw new Error(`"${name}": ${chosenDocs.error.error}`);
  const requestedId = typeof input.id === 'string' && /^[\w-]{1,40}$/.test(input.id) ? input.id : null;
  return {
    // Keep the id only if it is already this user's template (an id from another account is never reused).
    id: requestedId && existingIds.has(requestedId) ? requestedId : crypto.randomUUID(),
    userId, name, to, cc, bcc,
    subject: str(input.subject, config.MAX_SUBJECT).replace(/[\r\n]+/g, ' '),
    body: str(input.body, config.MAX_BODY_CHARS), // same limit as a message
    job: cleanJob(input.job),
    documentIds: chosenDocs.docs.map((doc) => doc.id),
    updatedAt: new Date(Date.parse(input.updatedAt) || Date.now()).toISOString(),
  };
}

const publicTemplate = ({ userId, ...rest }) => rest;
const myTemplates = (req) => db.find(db.C.TEMPLATES, (template) => template.userId === req.user.id);

router.get('/', (req, res) => res.json(myTemplates(req).map(publicTemplate)));

// Replaces the user's whole list (simple and safe: add / edit / delete all go through here).
router.put('/', async (req, res, next) => {
  try {
    const incoming = req.body && req.body.templates;
    if (!Array.isArray(incoming)) return res.status(400).json({ error: 'Expected a list of templates.' });
    if (incoming.length > config.MAX_TEMPLATES) return res.status(400).json({ error: `At most ${config.MAX_TEMPLATES} templates.` });
    const current = myTemplates(req);
    const existingIds = new Set(current.map((template) => template.id));
    let cleaned;
    try {
      cleaned = incoming.map((input, index) => cleanTemplate(input, index, req.user.id, existingIds));
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    const names = cleaned.map((template) => template.name.toLowerCase());
    const duplicateName = names.find((name, index) => names.indexOf(name) !== index);
    if (duplicateName) return res.status(400).json({ error: `Two templates are named "${duplicateName}". Use different names.` });
    const keptIds = new Set(cleaned.map((template) => template.id));
    await db.delMany(db.C.TEMPLATES, current.filter((template) => !keptIds.has(template.id)).map((template) => template.id));
    await db.putMany(db.C.TEMPLATES, cleaned);
    res.json(cleaned.map(publicTemplate));
  } catch (error) {
    next(error);
  }
});

module.exports = router;
