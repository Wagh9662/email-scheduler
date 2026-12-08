// Sends due jobs. Different users run in parallel (one job per user at a time, MAX_PARALLEL_JOBS overall),
// so one user's 500-email bulk never blocks everybody else. Errors are caught per job: nothing here can stop the server.
const crypto = require('crypto');
const config = require('../config');
const db = require('../db');
const auth = require('../auth');
const mailer = require('./mailer');
const wa = require('./whatsapp');
const jobsSvc = require('./jobs');

const QUOTA_WAIT_MS = 30 * 60 * 1000;
const MAX_OCCURRENCES = 366;
const runningUsers = new Set();
const runningJobs = new Set();
let runningCount = 0;

// A job whose owner was deleted while it was sending is dropped instead of saved, so it cannot come back
// as an ownerless job that waits forever.
const persist = (job) => (auth.getUser(job.userId) ? db.put(db.C.JOBS, job) : db.del(db.C.JOBS, job.id));
// Our own Message-ID: <es.JOBID.INDEX.RANDOM@sender-domain>. A reply carries it in In-Reply-To,
// which lets the Job finder tell which application got an answer.
function messageIdFor(job, index, from) {
  const address = from && typeof from === 'object' ? from.address : String(from || '');
  const domain = (address.match(/@([\w.-]+)>?\s*$/) || [])[1] || 'email-scheduler.local';
  return `<es.${job.id}.${index}.${crypto.randomBytes(4).toString('hex')}@${domain}>`;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitOrStop(job, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (job.cancelRequested) return;
    await sleep(Math.min(500, end - Date.now()));
  }
}
// Counts sent mail against the daily quota. Never throws: the mail is already out, so a counter problem must
// not make the job look unsent (that would send it again). Problems are logged.
const countUsed = (ctx, count) => mailer.addUsed(ctx.quotaKey, count)
  .catch((error) => console.error('[scheduler] quota not counted:', error.message));
// Saves progress without throwing (used right after a send, when a failed save must not cause a resend).
const persistQuietly = (job) => persist(job).catch((error) => console.error('[scheduler] job', job.id, 'not saved:', error.message));
function retryLater(job, ms, message) {
  job.status = 'pending';
  job.sendAt = new Date(Date.now() + ms).toISOString();
  job.error = message;
}

// ---------- repeats ----------
function weekdayIn(date, tz) {
  try { return new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: tz || 'UTC' }).format(date); } catch { return new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' }).format(date); }
}
function nextOccurrence(job) {
  const day = 24 * 3600 * 1000;
  const step = job.repeat === 'weekly' ? 7 * day : day;
  let t = Date.parse(job.baseAt || job.sendAt) + step;
  if (job.repeat === 'weekdays') while (['Sat', 'Sun'].includes(weekdayIn(new Date(t), job.timezone))) t += day;
  while (t < Date.now() - 60 * 1000) t += step; // the server was asleep: skip missed runs
  return new Date(t);
}
function makeNextJob(job) {
  if (!job.repeat || job.repeat === 'none' || (job.occurrence || 1) >= MAX_OCCURRENCES) return null;
  const next = nextOccurrence(job);
  if (job.repeatUntil && next.getTime() > Date.parse(job.repeatUntil)) return null;
  const { done, failedList, sentAt, messageId, error, attempts, cancelRequested, cancelledAt, nextId, ...rest } = job;
  return {
    ...rest, id: crypto.randomUUID(), seriesId: job.seriesId || job.id, occurrence: (job.occurrence || 1) + 1,
    createdAt: new Date().toISOString(), sendAt: next.toISOString(), baseAt: next.toISOString(), status: 'pending',
    attachments: (job.attachments || []).filter((a) => a.fileId && !a.removed).map((a) => ({ ...a })),
  };
}

// ---------- sending ----------
async function sendTogether(job, ctx) {
  const needed = job.to.length + job.cc.length + job.bcc.length;
  if (needed > mailer.remaining(ctx)) {
    return retryLater(job, QUOTA_WAIT_MS, `Daily email limit reached (${ctx.limit}/day, needs ${needed}). It continues automatically when the limit resets.`);
  }
  try {
    const from = ctx.from(job);
    const info = await ctx.transport.sendMail({
      from, to: job.to, messageId: messageIdFor(job, 0, from),
      cc: job.cc.length ? job.cc : undefined, bcc: job.bcc.length ? job.bcc : undefined,
      subject: job.subject, [job.isHtml ? 'html' : 'text']: job.body,
      attachments: await jobsSvc.loadAttachments(job),
    });
    // Sent: mark it at once; counting the quota cannot fail the job any more.
    job.status = 'sent';
    job.sentAt = new Date().toISOString();
    job.messageId = info.messageId;
    delete job.error;
    await countUsed(ctx, needed);
  } catch (e) {
    job.attempts = (job.attempts || 0) + 1;
    job.error = e.message;
    if (job.cancelRequested) { job.status = 'cancelled'; job.cancelledAt = new Date().toISOString(); return; }
    if (job.attempts < 3) retryLater(job, 60 * 1000, e.message); // retry in 1 minute, up to 3 times
    else job.status = 'failed';
  }
}

// One message per recipient (bulk email, or WhatsApp).
async function sendOneByOne(job, ctx) {
  job.done = job.done || 0;
  job.failedList = job.failedList || [];
  const isWa = job.channel === 'whatsapp';
  const attachments = await jobsSvc.loadAttachments(job);
  let consecutiveErrors = 0;
  while (job.done < job.to.length) {
    if (job.cancelRequested) { job.status = 'cancelled'; job.cancelledAt = new Date().toISOString(); return; }
    const owner = auth.getUser(job.userId);
    if (!owner || owner.active === false) return retryLater(job, 10 * 60 * 1000, 'Paused: this account is inactive.');
    if (isWa) {
      if (!wa.isConnected(job.userId)) return retryLater(job, 60 * 1000, 'WhatsApp is not connected – link it again. Retrying every minute.');
      if (wa.remainingToday(job.userId) <= 0) return retryLater(job, QUOTA_WAIT_MS, `Daily WhatsApp limit (${wa.DAILY_LIMIT}) reached – continues tomorrow.`);
    }
    const i = job.done;
    const recipient = job.to[i];
    const needed = isWa ? 0 : 1 + (i === 0 ? job.cc.length + job.bcc.length : 0);
    if (!isWa && needed > mailer.remaining(ctx)) {
      return retryLater(job, QUOTA_WAIT_MS, `Daily email limit reached (${ctx.limit}/day). ${job.done}/${job.to.length} sent – the rest continue automatically when the limit resets.`);
    }
    try {
      if (isWa) {
        const r = await wa.sendTo(job.userId, recipient, job.body, attachments);
        if (!r.ok) job.failedList.push({ email: '+' + recipient, error: r.error });
      } else {
        const from = ctx.from(job);
        await ctx.transport.sendMail({
          from, to: recipient, messageId: messageIdFor(job, i, from),
          cc: i === 0 && job.cc.length ? job.cc : undefined, // CC / BCC get one copy only
          bcc: i === 0 && job.bcc.length ? job.bcc : undefined,
          subject: job.subject, [job.isHtml ? 'html' : 'text']: job.body, attachments,
        });
        await countUsed(ctx, needed); // never throws: this recipient is not counted as an error
      }
      consecutiveErrors = 0;
    } catch (e) {
      consecutiveErrors++;
      job.error = e.message;
      if (consecutiveErrors >= 5) return retryLater(job, 10 * 60 * 1000, `Paused after repeated errors (retrying in 10 min): ${e.message}`);
      job.failedList.push({ email: isWa ? '+' + recipient : recipient, error: e.message });
    }
    job.done = i + 1;
    await persistQuietly(job); // after every recipient, so a restart continues where it stopped and never resends
    if (job.done < job.to.length) await waitOrStop(job, isWa ? wa.randomDelay() : config.SEND_DELAY_MS);
  }
  job.status = job.failedList.length === job.to.length ? 'failed' : 'sent';
  job.sentAt = new Date().toISOString();
  if (job.status === 'sent') delete job.error;
}

async function runJob(job) {
  runningUsers.add(job.userId);
  runningJobs.add(job.id);
  runningCount++;
  let sendFinished = false;
  try {
    job.status = 'sending';
    await persist(job);
    const user = auth.getUser(job.userId);
    let ctx = null;
    if (job.channel !== 'whatsapp') {
      try {
        ctx = await mailer.contextFor(user);
      } catch (e) {
        retryLater(job, 10 * 60 * 1000, e.message); // e.g. SMTP not set up yet / account inactive
      }
    }
    if (job.status === 'sending') {
      if (job.separate || job.channel === 'whatsapp') await sendOneByOne(job, ctx);
      else await sendTogether(job, ctx);
    }
    sendFinished = ['sent', 'failed', 'cancelled'].includes(job.status);
    delete job.cancelRequested;
    if (['sent', 'failed'].includes(job.status) && !job.nextId) {
      const next = makeNextJob(job);
      if (next) { job.nextId = next.id; await persist(next); }
    }
    if (['sent', 'failed', 'cancelled'].includes(job.status)) await jobsSvc.releaseFiles([job]);
    await persist(job);
  } catch (e) {
    console.error('[scheduler] job', job.id, e.message);
    // After the mail went out (status sent/failed/cancelled) a later problem (next repeat, files, saving) must
    // never put the job back in the queue: that would send it again. Only save its final state.
    if (sendFinished) { await persistQuietly(job); return; }
    try { retryLater(job, 5 * 60 * 1000, 'Temporary problem, retrying in 5 minutes.'); await persist(job); } catch { /* ignore */ }
  } finally {
    runningUsers.delete(job.userId);
    runningJobs.delete(job.id);
    runningCount--;
  }
}

function tick() {
  try {
    const now = Date.now();
    const due = db.find(db.C.JOBS, (j) => j.status === 'pending' && Date.parse(j.sendAt) <= now)
      .sort((a, b) => Date.parse(a.sendAt) - Date.parse(b.sendAt));
    for (const job of due) {
      if (runningCount >= config.MAX_PARALLEL_JOBS) break;
      if (runningUsers.has(job.userId)) continue;
      const owner = auth.getUser(job.userId);
      if (!owner || owner.active === false) continue; // inactive users' jobs wait
      runJob(job);
    }
  } catch (e) {
    console.error('[scheduler] tick', e.message);
  }
}

async function start() {
  // The server stopped while something was sending: continue where it left off.
  // Unfinished jobs of accounts that no longer exist would wait forever: remove them and their files.
  await jobsSvc.deleteJobs(db.find(db.C.JOBS, (job) => jobsSvc.ACTIVE.includes(job.status) && !auth.getUser(job.userId)));
  const interrupted = db.find(db.C.JOBS, (job) => job.status === 'sending');
  for (const job of interrupted) job.status = 'pending';
  await db.putMany(db.C.JOBS, interrupted); // one database call for all of them
  setInterval(tick, config.CHECK_EVERY_MS);
  tick();
}

const isRunning = (job) => runningJobs.has(job.id);

module.exports = { start, tick, isRunning };
