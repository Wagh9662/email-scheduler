// Job finder (signed-in user): settings, Gmail test, resume keywords, "check now", the job list.
const express = require('express');
const multer = require('multer');
const pdfParse = require('pdf-parse/lib/pdf-parse.js'); // the package's main file runs a self-test on load
const db = require('../db');
const jobfinder = require('../services/jobfinder');
const { keywordsFromResume } = require('../services/jobfinder/matcher');
const applySvc = require('../services/jobfinder/apply');
const jobsSvc = require('../services/jobs');
const scheduler = require('../services/scheduler');
const { limits } = require('../middleware/security');
const { str } = require('../lib/validate');

const router = express.Router();
const resumeUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 3 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, done) => done(null, /pdf$/i.test(file.mimetype) || /\.pdf$/i.test(file.originalname)),
});

router.get('/settings', (req, res) => res.json(jobfinder.publicSettings(req.user.id)));

router.put('/settings', limits.jobFinderSettings, async (req, res, next) => {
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

const POST_ID = /^[a-f0-9]{24}$/;
const MAX_BULK_IDS = 100;
const MAX_NOTES = 2000;

// GET /posts: filters, sort ('score' | 'salary' | 'newest'), minSalaryLpa, and view=top for the best new posts.
router.get('/posts', async (req, res, next) => {
  try {
    const q = req.query;
    const minSalary = Number.parseFloat(q.minSalaryLpa);
    const options = {
      status: ['all', ...db.POST_STATUSES].includes(q.status) ? q.status : 'all',
      minScore: Math.min(Math.max(parseInt(q.minScore, 10) || 0, 0), 100),
      search: str(q.search, 80).trim(),
      portal: /^[a-z0-9-]{2,30}$/.test(q.portal || '') ? q.portal : '',
      sort: ['score', 'salary', 'newest'].includes(q.sort) ? q.sort : 'score',
      minSalaryLpa: Number.isFinite(minSalary) ? Math.min(Math.max(minSalary, 0), 1000) : 0,
      page: q.page, pageSize: q.pageSize,
    };
    res.json(await jobfinder.listPosts(req.user.id, options, q.view === 'top' ? 'top' : 'list'));
  } catch (error) {
    next(error);
  }
});

// The user opened the list: posts received after now are "new" next time.
router.post('/seen', async (req, res, next) => {
  try {
    res.json(await jobfinder.markSeen(req.user.id));
  } catch (error) {
    next(error);
  }
});

// Bulk status change: { ids: [...max 100], status } -> { updated }. Other users' ids never match.
router.patch('/posts', async (req, res, next) => {
  try {
    const body = req.body || {};
    const ids = Array.isArray(body.ids) ? [...new Set(body.ids)] : null;
    if (!ids || !ids.length) return res.status(400).json({ field: 'ids', error: 'Choose at least one job.' });
    if (ids.length > MAX_BULK_IDS) return res.status(400).json({ field: 'ids', error: `Choose at most ${MAX_BULK_IDS} jobs at a time.` });
    if (!ids.every((id) => typeof id === 'string' && POST_ID.test(id))) return res.status(400).json({ field: 'ids', error: 'Invalid job list.' });
    const status = str(body.status, 20);
    if (!db.POST_STATUSES.includes(status)) return res.status(400).json({ field: 'status', error: 'Unknown status.' });
    res.json({ updated: await jobfinder.setPostsStatus(req.user.id, ids, status) });
  } catch (error) {
    next(error);
  }
});

// Reads { status?, notes?, interviewAt?, followUpAt? } from a request body. Returns { changes } or { field, error }.
function postChangesFrom(body) {
  const changes = {};
  if (body.status !== undefined) {
    const status = str(body.status, 20);
    if (!db.POST_STATUSES.includes(status)) return { field: 'status', error: 'Unknown status.' };
    changes.status = status;
  }
  if (body.notes !== undefined) {
    if (body.notes !== null && typeof body.notes !== 'string') return { field: 'notes', error: 'Notes must be text.' };
    if (String(body.notes || '').length > MAX_NOTES) return { field: 'notes', error: `Notes can be at most ${MAX_NOTES} characters.` };
    changes.notes = String(body.notes || '');
  }
  for (const field of ['interviewAt', 'followUpAt']) {
    if (body[field] === undefined) continue;
    if (body[field] === null || body[field] === '') { changes[field] = null; continue; }
    const when = typeof body[field] === 'string' ? new Date(str(body[field], 40)) : new Date(NaN);
    const year = when.getUTCFullYear();
    if (isNaN(when.getTime()) || year < 2000 || year > 2100) {
      return { field, error: field === 'interviewAt' ? 'Choose a valid interview date and time.' : 'Choose a valid follow-up date.' };
    }
    changes[field] = when;
  }
  if (!Object.keys(changes).length) return { field: 'status', error: 'Nothing to change.' };
  return { changes };
}

// Changes one post (status, notes, interview / follow-up dates). Returns the updated post.
router.patch('/posts/:id', async (req, res, next) => {
  try {
    const id = String(req.params.id);
    if (!POST_ID.test(id)) return res.status(404).json({ error: 'Job not found.' });
    const parsed = postChangesFrom(req.body || {});
    if (parsed.error) return res.status(400).json({ field: parsed.field, error: parsed.error });
    const post = await jobfinder.updatePost(req.user.id, id, parsed.changes); // only this user's job can match
    if (!post) return res.status(404).json({ error: 'Job not found.' });
    res.json(jobfinder.publicPost(req.user.id, post));
  } catch (error) {
    next(error);
  }
});

// Application tracker board (applied / replied / interview / offer / rejected).
router.get('/tracker', async (req, res, next) => {
  try {
    res.json(await jobfinder.tracker(req.user.id));
  } catch (error) {
    next(error);
  }
});

// Activity numbers for the last 7–90 days (default 30).
router.get('/stats', async (req, res, next) => {
  try {
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 7), 90);
    res.json(await jobfinder.stats(req.user.id, days));
  } catch (error) {
    next(error);
  }
});

// One-click apply to one post: schedules a normal email job (default: now), marks the post applied.
router.post('/posts/:id/apply', limits.send, async (req, res, next) => {
  try {
    const result = await applySvc.applyOne(req.user, String(req.params.id), req.body || {});
    if (!result.job) return res.status(result.status).json({ field: result.field, error: result.error });
    if (result.sendNow) scheduler.tick();
    res.status(201).json(jobsSvc.publicJob(result.job));
  } catch (error) {
    next(error);
  }
});

// Apply to many posts with one subject/message template, one email every gapMinutes.
router.post('/apply-bulk', limits.send, async (req, res, next) => {
  try {
    const result = await applySvc.applyBulk(req.user, req.body || {});
    if (result.status) return res.status(result.status).json({ field: result.field, error: result.error, skipped: result.skipped || [] });
    if (result.sendNow) scheduler.tick();
    res.status(result.created ? 201 : 200).json({ created: result.created, skipped: result.skipped, jobs: result.jobs.map(jobsSvc.publicJob) });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
