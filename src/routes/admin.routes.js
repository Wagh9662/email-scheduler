// Super admin only: list users (search + pagination), activate / deactivate, allow the shared email, delete.
// The admin can NOT see or change other users' passwords.
const express = require('express');
const db = require('../db');
const auth = require('../auth');
const mailer = require('../services/mailer');
const wa = require('../services/whatsapp');
const jobsSvc = require('../services/jobs');
const watchdog = require('../services/watchdog');
const jobfinder = require('../services/jobfinder');
const { safeId, str } = require('../lib/validate');

const router = express.Router();

function findManagedUser(req) {
  const id = safeId(req.params.id);
  if (!id || id === auth.ADMIN_ID) return null; // the admin account is never managed here
  return db.get(db.C.USERS, id);
}

// Adds counts for a page of users, computed in one pass over the data.
function withStats(users) {
  const ids = new Set(users.map((user) => user.id));
  const activeJobs = new Map();
  for (const job of db.find(db.C.JOBS, (item) => ids.has(item.userId) && jobsSvc.ACTIVE.includes(item.status))) {
    activeJobs.set(job.userId, (activeJobs.get(job.userId) || 0) + 1);
  }
  const summaries = mailer.summariesFor(users);
  return users.map((user) => ({
    ...auth.publicUser(user), ...summaries.get(user.id), activeJobs: activeJobs.get(user.id) || 0,
    invitedByName: auth.nameOf(user.invitedBy),
  }));
}

router.get('/users', (req, res) => {
  const status = ['active', 'inactive'].includes(req.query.status) ? req.query.status : 'all';
  const result = auth.listUsers({ search: str(req.query.search, 100), page: req.query.page, pageSize: req.query.pageSize, status });
  res.json({ ...result, items: withStats(result.items) });
});

router.patch('/users/:id', async (req, res, next) => {
  try {
    const user = findManagedUser(req);
    if (!user) return res.status(404).json({ error: 'User not found.' });
    const body = req.body || {};
    if (typeof body.active === 'boolean') user.active = body.active;
    if (typeof body.allowDefault === 'boolean') user.allowDefault = body.allowDefault;
    user.updatedAt = new Date().toISOString();
    await db.put(db.C.USERS, user);
    if (user.active === false) {
      // Running bulk sends stop before the next recipient; scheduled ones wait until reactivated.
      for (const job of db.find(db.C.JOBS, (item) => item.userId === user.id && item.status === 'sending')) job.cancelRequested = true;
    }
    mailer.forgetTransport(user.id);
    res.json(withStats([user])[0]);
  } catch (error) {
    next(error);
  }
});

router.delete('/users/:id', async (req, res, next) => {
  try {
    const user = findManagedUser(req);
    if (!user) return res.status(404).json({ error: 'User not found.' });
    if (user.active !== false) return res.status(409).json({ error: 'Deactivate this user first, then delete.' });
    const userJobs = db.find(db.C.JOBS, (job) => job.userId === user.id);
    // Running sends are asked to stop, then every job goes (running ones too: the scheduler drops a job whose
    // owner no longer exists instead of saving it back), and their attachment files are released.
    await jobsSvc.stopJobs(userJobs);
    await jobsSvc.deleteJobs(userJobs);
    await db.delMany(db.C.TEMPLATES, db.find(db.C.TEMPLATES, (template) => template.userId === user.id).map((template) => template.id));
    await db.del(db.C.USER_SETTINGS, user.id);
    await jobfinder.forgetUser(user.id);
    await db.del(db.C.USERS, user.id);
    mailer.forgetTransport(user.id);
    await wa.logout(user.id);
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

// Server health for the admin (memory, event-loop delay, recovered jobs).
router.get('/health', (req, res) => res.json({ ...watchdog.health(), sessionSecretOk: auth.SESSION_SECRET_OK }));

module.exports = router;
