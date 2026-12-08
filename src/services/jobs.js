// Building and checking scheduled messages ("jobs"). Attachments are stored as files in the
// database (not in memory), referenced by id, and removed when no job needs them any more.
const crypto = require('crypto');
const path = require('path');
const config = require('../config');
const db = require('../db');
const wa = require('./whatsapp');
const mailer = require('./mailer');
const documents = require('./documents');
const { isValidEmail, parseList, duplicatesIn, short, fieldError: err, cleanName, hasUnsafeHeaderChars, str } = require('../lib/validate');

const REPEATS = ['none', 'daily', 'weekdays', 'weekly'];
const ACTIVE = ['pending', 'sending'];

function validateFiles(files) {
  let total = 0;
  const seen = new Set();
  for (const f of files) {
    const name = String(f.originalname || '').slice(0, 200);
    const ext = path.extname(name).toLowerCase();
    if (!name || /[\\/\0]/.test(name)) return err('attachments', 'A file has an invalid name.');
    if (config.BLOCKED_EXT.has(ext)) return err('attachments', `"${name}": ${ext} files are blocked by email providers.`);
    if (!f.size) return err('attachments', `"${name}" is empty.`);
    const key = name + ':' + f.size;
    if (seen.has(key)) return err('attachments', `"${name}" is attached twice.`);
    seen.add(key);
    total += f.size;
  }
  if (total > config.MAX_TOTAL_MB * 1024 * 1024) return err('attachments', `Attachments are larger than ${config.MAX_TOTAL_MB} MB in total.`);
  return null;
}

function validateTime(body) {
  const sendNow = body.sendNow === 'true';
  const sendAt = sendNow ? new Date() : new Date(str(body.sendAt, 40));
  if (isNaN(sendAt.getTime())) return { error: err('sendAt', 'Choose a valid date and time.') };
  if (!sendNow && sendAt.getTime() < Date.now() - 60 * 1000) return { error: err('sendAt', 'The chosen time is in the past.') };
  if (sendAt.getTime() > Date.now() + 366 * 24 * 3600 * 1000) return { error: err('sendAt', 'Choose a time within the next year.') };
  const repeat = REPEATS.includes(body.repeat) ? body.repeat : 'none';
  if (body.repeat && !REPEATS.includes(body.repeat)) return { error: err('sendAt', 'Invalid repeat option.') };
  let repeatUntil = null;
  if (repeat !== 'none') {
    if (sendNow) return { error: err('sendAt', 'Repeat works with "Schedule" – pick the first date and time.') };
    if (body.repeatUntil) {
      const u = new Date(str(body.repeatUntil, 40));
      if (isNaN(u.getTime())) return { error: err('sendAt', 'Choose a valid "until" date.') };
      if (u.getTime() < sendAt.getTime()) return { error: err('sendAt', '"Until" date is before the first send.') };
      repeatUntil = u.toISOString();
    }
  }
  return { sendNow, sendAt, repeat, repeatUntil };
}

function baseJob(user, body, t) {
  return {
    id: crypto.randomUUID(), userId: user.id,
    timezone: str(body.timezone, 64), createdAt: new Date().toISOString(),
    sendAt: t.sendAt.toISOString(), baseAt: t.sendAt.toISOString(),
    repeat: t.repeat, repeatUntil: t.repeatUntil, occurrence: 1, status: 'pending', attachments: [],
  };
}

function validateEmail(user, body, files) {
  const to = parseList(body.to);
  const cc = parseList(body.cc);
  const bcc = parseList(body.bcc);
  const fields = { to, cc, bcc };
  const label = { to: 'To', cc: 'CC', bcc: 'BCC' };
  if (!to.length) return err('to', 'Add at least one "To" email address.');
  for (const f of ['to', 'cc', 'bcc']) {
    const bad = fields[f].filter((e) => !isValidEmail(e));
    if (bad.length) return err(f, `Invalid email in ${label[f]}: ${short(bad)}`);
    const dup = duplicatesIn(fields[f]);
    if (dup.length) return err(f, `Duplicate email in ${label[f]}: ${short(dup)}`);
  }
  const inTo = new Set(to);
  const inCc = new Set(cc);
  const ccDup = cc.filter((e) => inTo.has(e));
  if (ccDup.length) return err('cc', `Already in To: ${short(ccDup)}`);
  const bccDup = bcc.filter((e) => inTo.has(e) || inCc.has(e));
  if (bccDup.length) return err('bcc', `Already in To/CC: ${short(bccDup)}`);
  const total = to.length + cc.length + bcc.length;
  if (total > config.MAX_RECIPIENTS) return err('to', `Too many recipients (${total}). Maximum is ${config.MAX_RECIPIENTS}.`);
  const separate = body.separate === 'true';
  if (!separate && total > config.MAX_TOGETHER) return err('to', `More than ${config.MAX_TOGETHER} recipients: turn on "Send separately to each recipient".`);

  const { senders } = mailer.sendersFor(user);
  if (!senders.length) return err('from', 'Set up your email first: Settings → Email configuration.');
  const fromEmail = String(body.fromEmail || senders[0]).trim().toLowerCase();
  if (!senders.includes(fromEmail)) return err('from', `You can't send from "${fromEmail}". Allowed: ${senders.join(', ')}`);
  const fromName = body.fromName === undefined ? undefined : cleanName(body.fromName, 70);
  if (fromName && (fromName.length > 70 || hasUnsafeHeaderChars(fromName) || fromName.includes('@'))) {
    return err('from', 'Sender name cannot contain < > " @ or line breaks (max 70 characters).');
  }

  const subject = str(body.subject, config.MAX_SUBJECT + 1).trim();
  if (!subject) return err('subject', 'Subject is required.');
  if (subject.length > config.MAX_SUBJECT) return err('subject', `Subject is too long (max ${config.MAX_SUBJECT} characters).`);
  if (/[\r\n]/.test(subject)) return err('subject', 'Subject cannot contain line breaks.');
  const text = str(body.body, config.MAX_BODY_CHARS + 1);
  if (!text.trim()) return err('body', 'Message is required.');
  if (text.length > config.MAX_BODY_CHARS) return err('body', 'Message is too long.');

  const fileErr = validateFiles(files);
  if (fileErr) return fileErr;
  const t = validateTime(body);
  if (t.error) return t.error;
  return {
    job: { ...baseJob(user, body, t), channel: 'email', to, cc, bcc, subject, body: text, isHtml: body.isHtml === 'true', separate, fromName, fromEmail },
    sendNow: t.sendNow,
  };
}

function validateWhatsApp(user, body, files) {
  const raw = str(body.phones, 200000).split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
  if (!raw.length) return err('phones', 'Add at least one WhatsApp number.');
  const bad = raw.filter((p) => !wa.normalizePhone(p));
  if (bad.length) return err('phones', `Invalid number: ${short(bad)}`);
  const phones = raw.map(wa.normalizePhone);
  const dup = duplicatesIn(phones);
  if (dup.length) return err('phones', `Duplicate number: ${short(dup.map((p) => '+' + p))}`);
  if (phones.length > config.WA_MAX_PER_JOB) return err('phones', `Max ${config.WA_MAX_PER_JOB} numbers per WhatsApp job (to protect your number from a ban).`);
  const text = str(body.body, 4001);
  if (!text.trim()) return err('body', 'Message is required.');
  if (text.length > 4000) return err('body', 'WhatsApp message is too long (max 4000 characters).');
  const fileErr = validateFiles(files);
  if (fileErr) return fileErr;
  const t = validateTime(body);
  if (t.error) return t.error;
  return {
    job: { ...baseJob(user, body, t), channel: 'whatsapp', to: phones, cc: [], bcc: [], subject: text.split('\n')[0].slice(0, 80), body: text, separate: true },
    sendNow: t.sendNow,
  };
}

// Saves uploaded files to the database (in parallel) and records them on the job.
async function attachFiles(job, files) {
  const records = files.map((file) => ({
    filename: String(file.originalname).slice(0, 200), size: file.size,
    contentType: String(file.mimetype || '').slice(0, 100), fileId: crypto.randomUUID(),
  }));
  await Promise.all(records.map((record, index) => db.putFile(record.fileId, files[index].buffer)));
  job.attachments.push(...records);
}
// Bytes of attachment files this user's unfinished jobs keep in the database. From the cached job records
// (no database call); a file shared by repeats of one job is counted once.
function attachmentBytesInUse(userId) {
  const sizeById = new Map();
  for (const job of db.find(db.C.JOBS, (item) => item.userId === userId && ACTIVE.includes(item.status))) {
    for (const record of job.attachments || []) if (record.fileId && !record.removed) sizeById.set(record.fileId, record.size || 0);
  }
  let total = documents.bytesOf(userId); // saved documents (resume etc.) count too
  for (const size of sizeById.values()) total += size;
  return total;
}
// Reads all attachments of a job with one database call.
async function loadAttachments(job) {
  const records = (job.attachments || []).filter((record) => record.fileId && !record.removed);
  const buffers = await db.getFiles(records.map((record) => record.fileId));
  return records
    .filter((record) => buffers.has(record.fileId))
    .map((record) => ({ filename: record.filename, content: buffers.get(record.fileId), contentType: record.contentType }));
}
// Deletes attachment files that no other unfinished job still uses (repeats share them).
async function releaseFiles(jobsToRelease) {
  const releasing = new Set(jobsToRelease.map((job) => job.id));
  const stillUsed = new Set(
    db.find(db.C.JOBS, (other) => !releasing.has(other.id) && ACTIVE.includes(other.status))
      .flatMap((other) => (other.attachments || []).map((record) => record.fileId)),
  );
  for (const fileId of documents.allFileIds()) stillUsed.add(fileId); // never delete a saved document's file
  const unused = new Set();
  for (const job of jobsToRelease) {
    for (const record of job.attachments || []) {
      if (record.fileId && !stillUsed.has(record.fileId)) unused.add(record.fileId);
      record.removed = true;
    }
  }
  await db.delFiles([...unused]);
}

// Cancels scheduled jobs and asks running ones to stop (one bulk save). Used by Cancel, Stop all and the admin.
async function stopJobs(jobList) {
  const now = new Date().toISOString();
  const cancelled = jobList.filter((job) => job.status === 'pending');
  const running = jobList.filter((job) => job.status === 'sending');
  for (const job of cancelled) {
    job.status = 'cancelled';
    job.cancelledAt = now;
  }
  for (const job of running) job.cancelRequested = true; // stops before the next recipient
  await releaseFiles(cancelled);
  await db.putMany(db.C.JOBS, cancelled);
  return { cancelled: cancelled.length, stopping: running.length };
}
// Removes finished jobs completely.
async function deleteJobs(jobList) {
  await releaseFiles(jobList);
  await db.delMany(db.C.JOBS, jobList.map((job) => job.id));
}

// ---------- creating messages (POST /api/emails, Job finder apply and bulk apply share this) ----------
const QUOTA_BYTES = config.ATTACHMENT_QUOTA_MB * 1024 * 1024;
const quotaError = () => err('attachments', `Your scheduled messages already hold close to ${config.ATTACHMENT_QUOTA_MB} MB of attachments. Wait for some to be sent, or cancel a few, before adding more files.`);
const DUPLICATE_WINDOW_MS = 60 * 1000;
const duplicateKey = (job) => [job.channel || 'email', job.subject, [...job.to].sort().join(',')].join('|');
const isTwin = (a, b) => duplicateKey(a) === duplicateKey(b) && Math.abs(Date.parse(a.sendAt) - Date.parse(b.sendAt)) < DUPLICATE_WINDOW_MS;

// Validates and saves one or more messages with the same attachments: uploaded files plus saved documents
// (documentIds, read with one query). The files are stored ONCE and shared by every created job; releaseFiles
// deletes a file only when no unfinished job uses it any more. extras[i] is merged into job i (e.g. jobPostId).
// allOrNothing: one invalid message refuses all (normal scheduling); otherwise invalid ones are listed in `rejected`.
// Returns { jobs, sendNow, rejected: [{ index, status, field, error }] }, or { status, field, error } when refused.
async function scheduleJobs(user, { bodies, uploads = [], documentIds, extras = [], allOrNothing = true }) {
  const saved = await documents.filesFor(user.id, documentIds);
  if (saved.error) return { status: 400, ...saved.error };
  const files = [...uploads, ...saved.files];
  if (files.length > config.MAX_FILES) return { status: 400, ...err('attachments', `You can attach at most ${config.MAX_FILES} files.`) };
  const newBytes = files.reduce((sum, file) => sum + file.size, 0);
  if (newBytes && attachmentBytesInUse(user.id) + newBytes > QUOTA_BYTES) return { status: 400, ...quotaError() };
  const activeJobs = db.find(db.C.JOBS, (job) => job.userId === user.id && ACTIVE.includes(job.status));
  if (activeJobs.length + bodies.length > config.MAX_ACTIVE_JOBS_PER_USER) {
    return { status: 429, error: `You already have ${activeJobs.length} scheduled messages. Wait for some to finish or cancel a few.` };
  }
  const created = [];
  const rejected = [];
  let sendNow = false;
  bodies.forEach((body, index) => {
    const result = body.channel === 'whatsapp' ? validateWhatsApp(user, body, files) : validateEmail(user, body, files);
    if (result.error) return rejected.push({ index, status: 400, field: result.field, error: result.error });
    const job = Object.assign(result.job, extras[index] || {});
    if (activeJobs.some((other) => isTwin(other, job)) || created.some((other) => isTwin(other, job))) {
      return rejected.push({ index, status: 409, field: job.channel === 'whatsapp' ? 'body' : 'subject', error: 'This same message is already scheduled for this time.' });
    }
    created.push(job);
    sendNow = sendNow || result.sendNow;
  });
  if (allOrNothing && rejected.length) {
    const { index, ...refusal } = rejected[0];
    return refusal;
  }
  if (!created.length) return { jobs: [], rejected, sendNow: false };
  await attachFiles(created[0], files);
  for (const job of created.slice(1)) job.attachments = created[0].attachments.map((record) => ({ ...record }));
  try {
    await db.putMany(db.C.JOBS, created);
  } catch (saveError) {
    // No saved job points at these files, so nothing would ever remove them: delete them now. putMany has
    // already put the jobs in the memory cache, so take them out too (the scheduler must not send them).
    await Promise.all([
      db.delFiles(created[0].attachments.map((record) => record.fileId)),
      db.delMany(db.C.JOBS, created.map((job) => job.id)),
    ]).catch((cleanupError) => console.error('[jobs] cleanup after failed save:', cleanupError.message));
    throw saveError;
  }
  return { jobs: created, rejected, sendNow };
}

function publicJob(j) {
  const { cancelRequested, userId, ...rest } = j;
  return { channel: 'email', ...rest, attachments: (j.attachments || []).map((a) => ({ name: a.filename, size: a.size })) };
}

module.exports = { scheduleJobs, quotaError, QUOTA_BYTES, validateEmail, validateWhatsApp, attachFiles, attachmentBytesInUse, loadAttachments, releaseFiles, stopJobs, deleteJobs, publicJob, ACTIVE, REPEATS };
