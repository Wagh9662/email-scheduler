// "My documents" of the signed-in user: list, upload (PDF/DOC/DOCX, max 5 MB, max 3), delete.
const express = require('express');
const multer = require('multer');
const db = require('../db');
const documents = require('../services/documents');
const jobsSvc = require('../services/jobs');
const { limits, uploadSlot } = require('../middleware/security');
const { safeId } = require('../lib/validate');

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: documents.MAX_DOCUMENT_BYTES, files: 1, fields: 5, parts: 8 },
  fileFilter: (req, file, done) => done(null, documents.isAllowedName(file.originalname)),
});
const UPLOAD_ERRORS = {
  LIMIT_FILE_SIZE: 'The file is larger than 5 MB.',
  LIMIT_FILE_COUNT: 'Upload one file at a time.',
};

router.get('/', (req, res) => res.json(documents.documentsOf(req.user.id).map(documents.publicDocument)));

router.post('/', limits.documentUpload, uploadSlot, (req, res, next) => {
  if (documents.documentsOf(req.user.id).length >= documents.MAX_DOCUMENTS) {
    return res.status(400).json({ field: 'document', error: `You can save at most ${documents.MAX_DOCUMENTS} documents. Delete one first.` });
  }
  upload.single('document')(req, res, async (uploadError) => {
    try {
      if (uploadError) return res.status(400).json({ field: 'document', error: UPLOAD_ERRORS[uploadError.code] || 'Upload failed.' });
      const problem = documents.checkUpload(req.user.id, req.file);
      if (problem) return res.status(400).json(problem);
      if (jobsSvc.attachmentBytesInUse(req.user.id) + req.file.size > jobsSvc.QUOTA_BYTES) return res.status(400).json({ ...jobsSvc.quotaError(), field: 'document' });
      const doc = await documents.save(req.user.id, req.file);
      res.status(201).json(documents.publicDocument(doc));
    } catch (error) {
      next(error);
    }
  });
});

router.delete('/:id', async (req, res, next) => {
  try {
    const id = safeId(req.params.id);
    const doc = id ? db.get(db.C.DOCUMENTS, id) : null;
    if (!doc || doc.userId !== req.user.id) return res.status(404).json({ error: 'Document not found.' });
    await documents.remove([doc]);
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
