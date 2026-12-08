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
const DUPLICATE_WINDOW_MS = 60 * 1000;

const myJobs = (req) => db.find(db.C.JOBS, (job) => job.userId === req.user.id);
function findMyJob(req) {
  const id = safeId(req.params.id);
  const job = id ? db.get(db.C.JOBS, id) : null;
  return job && job.userId === req.user.id ? job : null;
}
const duplicateKey = (job) => [job.channel || 'email', job.subject, [...job.to].sort().join(',')].join('|');

router.get('/', (req, res) => res.json(myJobs(req).map(jobsSvc.publicJob)));

router.post('/', limits.send, uploadSlot, (req, res, next) => {
  upload.array('attachments', config.MAX_FILES)(req, res, async (uploadError) => {
    try {
      if (uploadError) return res.status(400).json({ field: 'attachments', error: UPLOAD_ERRORS[uploadError.code] || 'Upload failed.' });
      const existing = myJobs(req);
      const activeCount = existing.filter((job) => jobsSvc.ACTIVE.includes(job.status)).length;
      if (activeCount >= config.MAX_ACTIVE_JOBS_PER_USER) {
        return res.status(429).json({ error: `You already have ${activeCount} scheduled messages. Wait for some to finish or cancel a few.` });
      }
      const files = req.files || [];
      const body = req.body || {};
      const result = body.channel === 'whatsapp' ? jobsSvc.validateWhatsApp(req.user, body, files) : jobsSvc.validateEmail(req.user, body, files);
      if (result.error) return res.status(400).json(result);
      const { job, sendNow } = result;
      const key = duplicateKey(job);
      const twin = existing.find((other) => jobsSvc.ACTIVE.includes(other.status) && duplicateKey(other) === key
        && Math.abs(Date.parse(other.sendAt) - Date.parse(job.sendAt)) < DUPLICATE_WINDOW_MS);
      if (twin) return res.status(409).json({ field: job.channel === 'whatsapp' ? 'body' : 'subject', error: 'This same message is already scheduled for this time.' });
      await jobsSvc.attachFiles(job, files);
      await db.put(db.C.JOBS, job);
      if (sendNow) scheduler.tick();
      res.status(201).json(jobsSvc.publicJob(job));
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
