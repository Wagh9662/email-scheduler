// Scheduled messages of the signed-in user. Every lookup is limited to the user's own jobs.
const express = require('express');
const multer = require('multer');
const config = require('../config');
const db = require('../db');
const jobsSvc = require('../services/jobs');
const scheduler = require('../services/scheduler');
const { limits, uploadSlot } = require('../middleware/security');
const { safeId } = require('../lib/validate');

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.MAX_TOTAL_MB * 1024 * 1024, files: config.MAX_FILES, fields: 40, fieldSize: 2 * 1024 * 1024, parts: 60 },
});
const UPLOAD_ERRORS = {
  LIMIT_FILE_SIZE: `A file is larger than ${config.MAX_TOTAL_MB} MB.`,
  LIMIT_FILE_COUNT: `You can attach at most ${config.MAX_FILES} files.`,
  LIMIT_FIELD_VALUE: 'The message is too long.',
};

const myJobs = (req) => db.find(db.C.JOBS, (job) => job.userId === req.user.id);
function findMyJob(req) {
  const id = safeId(req.params.id);
  const job = id ? db.get(db.C.JOBS, id) : null;
  return job && job.userId === req.user.id ? job : null;
}

router.get('/', (req, res) => res.json(myJobs(req).map(jobsSvc.publicJob)));

// Refuses early, before the upload is read, when the user is already at the attachment quota.
function attachmentQuotaLeft(req, res, next) {
  if (jobsSvc.attachmentBytesInUse(req.user.id) >= jobsSvc.QUOTA_BYTES) return res.status(400).json(jobsSvc.quotaError());
  next();
}

router.post('/', limits.send, attachmentQuotaLeft, uploadSlot, (req, res, next) => {
  upload.array('attachments', config.MAX_FILES)(req, res, async (uploadError) => {
    try {
      if (uploadError) return res.status(400).json({ field: 'attachments', error: UPLOAD_ERRORS[uploadError.code] || 'Upload failed.' });
      // Same path as Job finder "apply": uploads + saved documents (documentIds), quota, caps, checks, save.
      const body = req.body || {};
      const result = await jobsSvc.scheduleJobs(req.user, { bodies: [body], uploads: req.files || [], documentIds: body.documentIds });
      if (!result.jobs) return res.status(result.status).json({ field: result.field, error: result.error });
      if (result.sendNow) scheduler.tick();
      res.status(201).json(jobsSvc.publicJob(result.jobs[0]));
    } catch (error) {
      next(error);
    }
  });
});

// Stop every scheduled and running job of this user.
router.post('/stop-all', async (req, res, next) => {
  try {
    res.json(await jobsSvc.stopJobs(myJobs(req)));
  } catch (error) {
    next(error);
  }
});

// Cancel a scheduled job, stop a running one, or remove a finished one from the list.
router.delete('/:id', async (req, res, next) => {
  try {
    const job = findMyJob(req);
    if (!job) return res.status(404).json({ error: 'Not found.' });
    if (jobsSvc.ACTIVE.includes(job.status)) await jobsSvc.stopJobs([job]);
    else await jobsSvc.deleteJobs([job]);
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
