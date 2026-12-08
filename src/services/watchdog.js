// Watchdog: keeps the server healthy without anyone watching.
// - Jobs stuck in "sending" (no progress for a long time) are put back in the queue.
// - Memory is watched; if it keeps growing past the limit, the process exits cleanly so the host restarts it
//   (Render restarts crashed services automatically, and the scheduler resumes from MongoDB).
// - Event-loop delay is measured and reported in /health.
const { monitorEventLoopDelay } = require('perf_hooks');
const db = require('../db');

const CHECK_EVERY_MS = 60 * 1000;
const STUCK_AFTER_MS = 30 * 60 * 1000;
const MEMORY_LIMIT_MB = Number(process.env.WATCHDOG_MEMORY_MB || 450); // Render free plan has 512 MB
const MEMORY_STRIKES_TO_RESTART = 3;
const FINISHED_JOB_RETENTION_DAYS = Number(process.env.JOB_RETENTION_DAYS || 30);
const FINISHED = ['sent', 'failed', 'cancelled'];

const loopDelay = monitorEventLoopDelay({ resolution: 20 });
loopDelay.enable();
const progress = new Map(); // jobId -> { done, since }
let memoryStrikes = 0;
let lastCheck = null;
let recovered = 0;

function memoryMb() {
  return Math.round(process.memoryUsage().rss / 1024 / 1024);
}

async function recoverStuckJobs(isRunning) {
  const now = Date.now();
  const stuck = [];
  for (const job of db.find(db.C.JOBS, (item) => item.status === 'sending')) {
    const seen = progress.get(job.id);
    if (!seen || seen.done !== (job.done || 0)) {
      progress.set(job.id, { done: job.done || 0, since: now });
      continue;
    }
    if (now - seen.since > STUCK_AFTER_MS && !isRunning(job)) stuck.push(job);
  }
  for (const job of stuck) {
    job.status = 'pending';
    job.sendAt = new Date(now).toISOString();
    job.error = 'Recovered by the watchdog after it stopped making progress.';
    progress.delete(job.id);
  }
  await db.putMany(db.C.JOBS, stuck);
  recovered += stuck.length;
  // Forget jobs that are no longer sending.
  for (const id of progress.keys()) {
    const job = db.get(db.C.JOBS, id);
    if (!job || job.status !== 'sending') progress.delete(id);
  }
}

// Finished jobs older than the retention period are removed (history stays in each user's browser).
async function pruneOldJobs() {
  const cutoff = Date.now() - FINISHED_JOB_RETENTION_DAYS * 86400000;
  const old = db.find(db.C.JOBS, (job) => FINISHED.includes(job.status) && Date.parse(job.sentAt || job.cancelledAt || job.sendAt) < cutoff);
  await db.delMany(db.C.JOBS, old.map((job) => job.id));
  return old.length;
}

function checkMemory() {
  const used = memoryMb();
  memoryStrikes = used > MEMORY_LIMIT_MB ? memoryStrikes + 1 : 0;
  if (memoryStrikes >= MEMORY_STRIKES_TO_RESTART) {
    console.error(`[watchdog] memory ${used} MB above ${MEMORY_LIMIT_MB} MB for ${memoryStrikes} checks – restarting cleanly`);
    process.exit(1); // the host starts a fresh process; scheduled jobs are safe in MongoDB
  }
}

function start(isRunning) {
  const timer = setInterval(async () => {
    try {
      await recoverStuckJobs(isRunning);
      await pruneOldJobs();
      checkMemory();
      lastCheck = new Date().toISOString();
    } catch (error) {
      console.error('[watchdog]', error.message);
    }
  }, CHECK_EVERY_MS);
  timer.unref();
}

function health() {
  return {
    memoryMb: memoryMb(),
    eventLoopDelayMs: Math.round(loopDelay.mean / 1e6),
    eventLoopDelayP99Ms: Math.round(loopDelay.percentile(99) / 1e6),
    uptimeSec: Math.round(process.uptime()),
    lastCheck,
    recoveredJobs: recovered,
  };
}

module.exports = { start, health };
