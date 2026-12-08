// Job finder (signed-in user): settings, Gmail test, resume keywords, "check now", the job list.
const express = require('express');
const multer = require('multer');
const pdfParse = require('pdf-parse/lib/pdf-parse.js'); // the package's main file runs a self-test on load
const db = require('../db');
const jobfinder = require('../services/jobfinder');
const { keywordsFromResume } = require('../services/jobfinder/matcher');
const { limits } = require('../middleware/security');
const { str } = require('../lib/validate');

const router = express.Router();
const resumeUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 3 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, done) => done(null, /pdf$/i.test(file.mimetype) || /\.pdf$/i.test(file.originalname)),
});

router.get('/settings', (req, res) => res.json(jobfinder.publicSettings(req.user.id)));

router.put('/settings', async (req, res, next) => {
  try {
    const previous = jobfinder.settingsOf(req.user.id);
    let next;
    try {
      next = jobfinder.cleanSettings(req.body || {}, previous);
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    await db.put(db.C.JOB_FINDER, next);
    const profileChanged = ['keywords', 'cities', 'exclude', 'experienceYears', 'remoteOk']
      .some((field) => JSON.stringify(previous[field]) !== JSON.stringify(next[field]));
    if (profileChanged) await jobfinder.rescore(req.user.id);
    res.json(jobfinder.publicSettings(req.user.id));
  } catch (error) {
    next(error);
  }
});

// Tries the Gmail login with what is in the form (or the saved password).
router.post('/test', limits.smtpTest, async (req, res) => {
  try {
    const saved = jobfinder.settingsOf(req.user.id);
    const draft = jobfinder.cleanSettings({ ...saved, ...(req.body || {}), enabled: false }, saved);
    if (!draft.gmail || !draft.passEnc) return res.status(400).json({ error: 'Enter your Gmail address and App Password.' });
    const result = await jobfinder.testAccount(jobfinder.accountOf(draft));
    res.json({ ok: true, message: `Connected. ${result.alertsLast7Days} job alert email${result.alertsLast7Days === 1 ? '' : 's'} in the last 7 days.` });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// Reads a resume PDF and suggests keywords. The file itself is not stored.
router.post('/resume', limits.smtpTest, resumeUpload.single('resume'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Upload your resume as a PDF (max 3 MB).' });
  try {
    const { text } = await pdfParse(req.file.buffer);
    const keywords = keywordsFromResume(text);
    const settings = jobfinder.settingsOf(req.user.id);
    await db.put(db.C.JOB_FINDER, { ...settings, resumeName: str(req.file.originalname, 120) });
    res.json({ keywords, name: req.file.originalname, found: keywords.length });
  } catch {
    res.status(400).json({ error: 'Could not read this PDF. Try another file (a text PDF, not a scanned image).' });
  }
});

router.post('/check', limits.smtpTest, async (req, res) => {
  try {
    const result = await jobfinder.check(req.user.id);
    if (result.busy) return res.status(409).json({ error: 'A check is already running. Try again in a minute.' });
    res.json(result);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

router.get('/posts', async (req, res, next) => {
  try {
    const q = req.query;
    const result = await db.findJobPosts(req.user.id, {
      status: ['all', ...db.POST_STATUSES].includes(q.status) ? q.status : 'all',
      minScore: Math.min(Math.max(parseInt(q.minScore, 10) || 0, 0), 100),
      search: str(q.search, 80).trim(),
      portal: /^[a-z0-9-]{2,30}$/.test(q.portal || '') ? q.portal : '',
      page: q.page, pageSize: q.pageSize,
    });
    res.json({ ...result, items: result.items.map(({ userId, dupKey, ...post }) => post) });
  } catch (error) {
    next(error);
  }
});

router.patch('/posts/:id', async (req, res, next) => {
  try {
    const id = String(req.params.id);
    if (!/^[a-f0-9]{24}$/.test(id)) return res.status(404).json({ error: 'Job not found.' });
    const status = str((req.body || {}).status, 20);
    if (!db.POST_STATUSES.includes(status)) return res.status(400).json({ error: 'Unknown status.' });
    const post = await db.setJobPostStatus(req.user.id, id, status); // only this user's job can match
    if (!post) return res.status(404).json({ error: 'Job not found.' });
    res.json({ id: post.id, status: post.status });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
