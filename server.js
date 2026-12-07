require('dotenv').config();
const express = require('express');
const multer = require('multer');
const nodemailer = require('nodemailer');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const store = require('./store');
const wa = require('./whatsapp');

const PORT = process.env.PORT || 3000;
const CHECK_EVERY_MS = 5 * 1000;
const SEND_DELAY_MS = Number(process.env.SEND_DELAY_MS || 1500);
const MAX_FILES = 10;
const MAX_TOTAL_MB = Number(process.env.MAX_TOTAL_MB || 10);
const MAX_RECIPIENTS = Number(process.env.MAX_RECIPIENTS || 1000);
const MAX_TOGETHER = 50; // above this, "send separately" is required
const MAX_SUBJECT = 255;
const WA_MAX_PER_JOB = Number(process.env.WA_MAX_PER_JOB || 100);
const BLOCKED_EXT = new Set([
  '.exe', '.bat', '.cmd', '.com', '.msi', '.scr', '.vbs', '.js', '.jse', '.wsf',
  '.ps1', '.jar', '.apk', '.dll', '.reg', '.hta', '.cpl', '.lnk',
]);

// ---------- mail transport ----------
const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST || 'smtp.gmail.com',
  port: Number(process.env.SMTP_PORT || 465),
  secure: String(process.env.SMTP_SECURE || 'true') === 'true',
  auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  connectionTimeout: 15000,
  greetingTimeout: 15000,
  socketTimeout: 60000,
});
const FROM = process.env.MAIL_FROM || process.env.SMTP_USER;

// ---------- senders ----------
// MAIL_FROM = default sender, e.g. "Rahul Wagh <rahul@gmail.com>".
// MAIL_SENDERS = extra sender addresses (comma separated). Each one must be verified
// in Brevo (Senders, Domains & Dedicated IPs) or Brevo will refuse to send.
function parseAddress(s) {
  const m = String(s || '').match(/^\s*"?([^"<]*?)"?\s*<\s*([^>]+)\s*>\s*$/);
  if (m) return { name: m[1].trim(), email: m[2].trim().toLowerCase() };
  return { name: '', email: String(s || '').trim().toLowerCase() };
}
const DEFAULT_SENDER = parseAddress(FROM);
const SENDERS = [DEFAULT_SENDER.email]
  .concat(String(process.env.MAIL_SENDERS || '').split(',').map((e) => e.trim().toLowerCase()))
  .filter((e, i, a) => e && a.indexOf(e) === i);
function fromFor(job) {
  const email = job.fromEmail && SENDERS.includes(job.fromEmail) ? job.fromEmail : DEFAULT_SENDER.email;
  const name = job.fromName !== undefined ? job.fromName : DEFAULT_SENDER.name;
  return name ? { name, address: email } : email;
}

// ---------- validation helpers (same rules as public/app.js) ----------
const EMAIL_RE = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24}$/;
function isValidEmail(e) {
  return e.length <= 254 && e.split('@')[0].length <= 64 && EMAIL_RE.test(e);
}
function parseList(value) {
  return String(value || '')
    .split(/[,;\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}
function duplicatesIn(list) {
  const seen = new Set();
  const dup = new Set();
  for (const e of list) (seen.has(e) ? dup : seen).add(e);
  return [...dup];
}
function short(list, n = 5) {
  return list.slice(0, n).join(', ') + (list.length > n ? ` (+${list.length - n} more)` : '');
}
const err = (field, error) => ({ field, error });

function validateFiles(files) {
  let totalSize = 0;
  const seen = new Set();
  for (const f of files) {
    const ext = path.extname(f.originalname).toLowerCase();
    if (BLOCKED_EXT.has(ext)) return err('attachments', `"${f.originalname}": ${ext} files are blocked by email providers.`);
    if (!f.size) return err('attachments', `"${f.originalname}" is empty.`);
    const key = f.originalname + ':' + f.size;
    if (seen.has(key)) return err('attachments', `"${f.originalname}" is attached twice.`);
    seen.add(key);
    totalSize += f.size;
  }
  if (totalSize > MAX_TOTAL_MB * 1024 * 1024) return err('attachments', `Attachments are larger than ${MAX_TOTAL_MB} MB in total.`);
  return null;
}
function validateTime(body) {
  const sendNow = body.sendNow === 'true';
  const sendAt = sendNow ? new Date() : new Date(body.sendAt);
  if (isNaN(sendAt.getTime())) return { error: err('sendAt', 'Choose a valid date and time.') };
  if (!sendNow && sendAt.getTime() < Date.now() - 60 * 1000) return { error: err('sendAt', 'The chosen time is in the past.') };
  if (sendAt.getTime() > Date.now() + 366 * 24 * 3600 * 1000) return { error: err('sendAt', 'Choose a time within the next year.') };

  const repeat = String(body.repeat || 'none');
  if (!REPEATS.includes(repeat)) return { error: err('sendAt', 'Invalid repeat option.') };
  let repeatUntil = null;
  if (repeat !== 'none') {
    if (sendNow) return { error: err('sendAt', 'Repeat works with "Schedule" – pick the first date and time.') };
    if (body.repeatUntil) {
      const u = new Date(body.repeatUntil);
      if (isNaN(u.getTime())) return { error: err('sendAt', 'Choose a valid "until" date.') };
      if (u.getTime() < sendAt.getTime()) return { error: err('sendAt', '"Until" date is before the first send.') };
      repeatUntil = u.toISOString();
    }
  }
  return { sendNow, sendAt, repeat, repeatUntil };
}

// ---------- repeating jobs ----------
const REPEATS = ['none', 'daily', 'weekdays', 'weekly'];
const MAX_OCCURRENCES = 366;
function weekdayIn(date, tz) {
  try {
    return new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: tz || 'UTC' }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' }).format(date);
  }
}
function nextOccurrence(job) {
  const day = 24 * 3600 * 1000;
  let t = Date.parse(job.baseAt || job.sendAt) + (job.repeat === 'weekly' ? 7 * day : day);
  if (job.repeat === 'weekdays') {
    while (['Sat', 'Sun'].includes(weekdayIn(new Date(t), job.timezone))) t += day;
  }
  // If the server was asleep for a long time, skip occurrences that are already in the past.
  while (t < Date.now() - 60 * 1000) t += job.repeat === 'weekly' ? 7 * day : day;
  return new Date(t);
}
function makeNextJob(job, attachmentsCopy) {
  if (!job.repeat || job.repeat === 'none') return null;
  if ((job.occurrence || 1) >= MAX_OCCURRENCES) return null;
  const next = nextOccurrence(job);
  if (job.repeatUntil && next.getTime() > Date.parse(job.repeatUntil)) return null;
  const { done, failedList, sentAt, messageId, error, attempts, cancelRequested, cancelledAt, ...rest } = job;
  return {
    ...rest,
    id: crypto.randomUUID(),
    seriesId: job.seriesId || job.id,
    occurrence: (job.occurrence || 1) + 1,
    createdAt: new Date().toISOString(),
    sendAt: next.toISOString(),
    baseAt: next.toISOString(),
    status: 'pending',
    attachments: attachmentsCopy,
  };
}

function baseJob(body, files, t) {
  const sendAt = t.sendAt;
  return {
    id: crypto.randomUUID(),
    timezone: String(body.timezone || '').slice(0, 64),
    createdAt: new Date().toISOString(),
    sendAt: sendAt.toISOString(),
    baseAt: sendAt.toISOString(),
    repeat: t.repeat || 'none',
    repeatUntil: t.repeatUntil || null,
    occurrence: 1,
    status: 'pending',
    attachments: files.map((f) => ({
      filename: f.originalname,
      size: f.size,
      contentType: f.mimetype,
      data: f.buffer.toString('base64'),
    })),
  };
}

function validateEmailRequest(body, files) {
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
  if (total > MAX_RECIPIENTS) return err('to', `Too many recipients (${total}). Maximum is ${MAX_RECIPIENTS}.`);
  const separate = body.separate === 'true';

  const fromEmail = String(body.fromEmail || DEFAULT_SENDER.email).trim().toLowerCase();
  if (!SENDERS.includes(fromEmail)) return err('from', `"${fromEmail}" is not a verified sender. Allowed: ${SENDERS.join(', ')}`);
  const fromName = body.fromName === undefined ? DEFAULT_SENDER.name : String(body.fromName).trim();
  if (fromName.length > 70) return err('from', 'Sender name is too long (max 70 characters).');
  if (/[<>"\r\n@]/.test(fromName)) return err('from', 'Sender name cannot contain < > " @ or line breaks.');
  if (!separate && total > MAX_TOGETHER) {
    return err('to', `More than ${MAX_TOGETHER} recipients: turn on "Send separately to each recipient".`);
  }

  const subject = String(body.subject || '').trim();
  if (!subject) return err('subject', 'Subject is required.');
  if (subject.length > MAX_SUBJECT) return err('subject', `Subject is too long (max ${MAX_SUBJECT} characters).`);
  if (/[\r\n]/.test(subject)) return err('subject', 'Subject cannot contain line breaks.');

  const text = String(body.body || '');
  if (!text.trim()) return err('body', 'Message is required.');

  const fileErr = validateFiles(files);
  if (fileErr) return fileErr;
  const t = validateTime(body);
  if (t.error) return t.error;

  return {
    job: { ...baseJob(body, files, t), channel: 'email', to, cc, bcc, subject, body: text, isHtml: body.isHtml === 'true', separate, fromName, fromEmail },
    sendNow: t.sendNow,
  };
}

function validateWhatsAppRequest(body, files) {
  const raw = String(body.phones || '').split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
  if (!raw.length) return err('phones', 'Add at least one WhatsApp number.');
  const bad = raw.filter((p) => !wa.normalizePhone(p));
  if (bad.length) return err('phones', `Invalid number: ${short(bad)}`);
  const phones = raw.map(wa.normalizePhone);
  const dup = duplicatesIn(phones);
  if (dup.length) return err('phones', `Duplicate number: ${short(dup.map((p) => '+' + p))}`);
  if (phones.length > WA_MAX_PER_JOB) return err('phones', `Max ${WA_MAX_PER_JOB} numbers per WhatsApp job (to protect your number from a ban).`);

  const text = String(body.body || '');
  if (!text.trim()) return err('body', 'Message is required.');
  if (text.length > 4000) return err('body', 'WhatsApp message is too long (max 4000 characters).');

  const fileErr = validateFiles(files);
  if (fileErr) return fileErr;
  const t = validateTime(body);
  if (t.error) return t.error;

  return {
    job: { ...baseJob(body, files, t), channel: 'whatsapp', to: phones, cc: [], bcc: [], subject: text.split('\n')[0].slice(0, 80), body: text, separate: true },
    sendNow: t.sendNow,
  };
}

// ---------- jobs ----------
let jobs = [];
const persist = (job) => store.save(job).catch((e) => console.error('[store]', e.message));

function publicJob(j) {
  const { attachments, cancelRequested, ...rest } = j;
  return { channel: 'email', ...rest, attachments: (attachments || []).map((a) => ({ name: a.filename, size: a.size })) };
}
function decodedAttachments(job) {
  return (job.attachments || [])
    .filter((a) => a.data)
    .map((a) => ({ filename: a.filename, content: Buffer.from(a.data, 'base64'), contentType: a.contentType }));
}
function dropAttachmentData(job) {
  for (const a of job.attachments || []) delete a.data; // keep name/size for the history list
}
function markCancelled(job) {
  job.status = 'cancelled';
  job.cancelledAt = new Date().toISOString();
  dropAttachmentData(job);
}

// Sleep that wakes up early when the job is stopped.
async function waitOrStop(job, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (job.cancelRequested) return;
    await new Promise((r) => setTimeout(r, Math.min(500, end - Date.now())));
  }
}

// ---------- daily email quota (Brevo free plan: 300 emails / day) ----------
// Every recipient counts as one email, CC and BCC included.
const MAIL_DAILY_LIMIT = Number(process.env.MAIL_DAILY_LIMIT || 300);
const APP_TZ = process.env.APP_TIMEZONE || 'Asia/Kolkata';
const MAIL_STATS_FILE = path.join(process.env.DATA_DIR || path.join(__dirname, 'data'), 'mail-stats.json');
const QUOTA_WAIT_MS = 30 * 60 * 1000;
function todayKey() {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: APP_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}
function readMailStats() {
  try {
    const s = JSON.parse(fs.readFileSync(MAIL_STATS_FILE, 'utf8'));
    if (s.date === todayKey()) return s;
  } catch { /* first run */ }
  return { date: todayKey(), count: 0 };
}
function addMailSent(n) {
  const s = readMailStats();
  s.count += n;
  try {
    fs.mkdirSync(path.dirname(MAIL_STATS_FILE), { recursive: true });
    fs.writeFileSync(MAIL_STATS_FILE, JSON.stringify(s));
  } catch (e) {
    console.error('[quota]', e.message);
  }
}
const mailRemaining = () => Math.max(0, MAIL_DAILY_LIMIT - readMailStats().count);
function waitForQuota(job, needed) {
  job.status = 'pending';
  job.sendAt = new Date(Date.now() + QUOTA_WAIT_MS).toISOString();
  job.error = `Daily email limit reached (${MAIL_DAILY_LIMIT}/day, needs ${needed}, ${mailRemaining()} left). ` +
    'Waiting – it continues automatically when the limit resets tomorrow.';
}
function usage() {
  const s = readMailStats();
  return {
    email: { sentToday: s.count, dailyLimit: MAIL_DAILY_LIMIT, remaining: mailRemaining(), date: s.date, timezone: APP_TZ },
    whatsapp: { sentToday: wa.getStatus().sentToday, dailyLimit: wa.DAILY_LIMIT, remaining: wa.remainingToday() },
  };
}

// ---------- email sending ----------
async function sendTogether(job) {
  const needed = job.to.length + job.cc.length + job.bcc.length;
  if (needed > mailRemaining()) return waitForQuota(job, needed);
  try {
    const info = await transporter.sendMail({
      from: fromFor(job),
      to: job.to,
      cc: job.cc.length ? job.cc : undefined,
      bcc: job.bcc.length ? job.bcc : undefined,
      subject: job.subject,
      [job.isHtml ? 'html' : 'text']: job.body,
      attachments: decodedAttachments(job),
    });
    job.status = 'sent';
    job.sentAt = new Date().toISOString();
    job.messageId = info.messageId;
    addMailSent(needed);
    delete job.error;
    dropAttachmentData(job);
    console.log(`[sent] ${job.id} -> ${job.to.join(', ')}`);
  } catch (e) {
    job.attempts = (job.attempts || 0) + 1;
    job.error = e.message;
    if (job.cancelRequested) return markCancelled(job);
    if (job.attempts < 3) {
      job.status = 'pending'; // retry in 1 minute, up to 3 times
      job.sendAt = new Date(Date.now() + 60 * 1000).toISOString();
    } else {
      job.status = 'failed';
      dropAttachmentData(job);
    }
    console.error(`[error] ${job.id}: ${e.message}`);
  }
}

// One separate message per recipient (email or WhatsApp).
async function sendOneByOne(job) {
  job.done = job.done || 0;
  job.failedList = job.failedList || [];
  const attachments = decodedAttachments(job);
  const isWa = job.channel === 'whatsapp';
  let consecutiveErrors = 0;

  while (job.done < job.to.length) {
    if (job.cancelRequested) return markCancelled(job);

    if (isWa) {
      if (!wa.isConnected()) {
        job.status = 'pending';
        job.sendAt = new Date(Date.now() + 60 * 1000).toISOString();
        job.error = 'WhatsApp is not connected – scan the QR code. Retrying every minute.';
        return;
      }
      if (wa.remainingToday() <= 0) {
        const next = new Date();
        next.setDate(next.getDate() + 1);
        next.setHours(9, 0, 0, 0);
        job.status = 'pending';
        job.sendAt = next.toISOString();
        job.error = `Daily WhatsApp limit (${wa.DAILY_LIMIT}) reached – continues tomorrow 9:00 AM.`;
        return;
      }
    }

    const i = job.done;
    const recipient = job.to[i];
    const needed = isWa ? 0 : 1 + (i === 0 ? job.cc.length + job.bcc.length : 0);
    if (!isWa && needed > mailRemaining()) return waitForQuota(job, needed);
    try {
      if (isWa) {
        const r = await wa.sendTo(recipient, job.body, attachments);
        if (!r.ok) job.failedList.push({ email: '+' + recipient, error: r.error });
      } else {
        await transporter.sendMail({
          from: fromFor(job),
          to: recipient,
          // CC / BCC get one copy only (with the first email), not one per recipient.
          cc: i === 0 && job.cc.length ? job.cc : undefined,
          bcc: i === 0 && job.bcc.length ? job.bcc : undefined,
          subject: job.subject,
          [job.isHtml ? 'html' : 'text']: job.body,
          attachments,
        });
        addMailSent(needed);
      }
      consecutiveErrors = 0;
    } catch (e) {
      consecutiveErrors++;
      job.error = e.message;
      console.error(`[error] ${job.id} ${recipient}: ${e.message}`);
      if (consecutiveErrors >= 5) {
        // Probably a limit or login problem: pause and resume from here in 10 minutes.
        job.status = 'pending';
        job.sendAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
        job.error = `Paused after repeated errors (retrying in 10 min): ${e.message}`;
        return;
      }
      job.failedList.push({ email: isWa ? '+' + recipient : recipient, error: e.message });
    }
    job.done = i + 1;
    if (job.done % (isWa ? 1 : 10) === 0) await persist(job); // a restart resumes, it does not resend
    if (job.done < job.to.length) await waitOrStop(job, isWa ? wa.randomDelay() : SEND_DELAY_MS);
  }
  job.status = job.failedList.length === job.to.length ? 'failed' : 'sent';
  job.sentAt = new Date().toISOString();
  if (job.status === 'sent') delete job.error;
  dropAttachmentData(job);
  console.log(`[done] ${job.channel} ${job.id}: ${job.to.length - job.failedList.length}/${job.to.length} sent`);
}

let running = false;
async function processDueJobs() {
  if (running) return;
  running = true;
  try {
    for (;;) {
      const now = Date.now();
      const job = jobs
        .filter((j) => j.status === 'pending' && Date.parse(j.sendAt) <= now)
        .sort((a, b) => Date.parse(a.sendAt) - Date.parse(b.sendAt))[0];
      if (!job) break;
      job.status = 'sending';
      await persist(job);
      // Keep a copy of the attachments for the next repeat (sending clears them from this job).
      const attachmentsCopy = (job.attachments || []).map((a) => ({ ...a }));
      if (job.separate || job.channel === 'whatsapp') await sendOneByOne(job);
      else await sendTogether(job);
      delete job.cancelRequested;
      await persist(job);
      // A repeating job schedules its next run once this one is finished (sent or failed).
      // Cancelling a job stops the series.
      if (['sent', 'failed'].includes(job.status) && !job.nextId) {
        const next = makeNextJob(job, attachmentsCopy);
        if (next) {
          job.nextId = next.id;
          jobs.push(next);
          await persist(job);
          await persist(next);
          console.log(`[repeat] ${job.seriesId || job.id}: next run #${next.occurrence} at ${next.sendAt}`);
        }
      }
    }
  } catch (e) {
    console.error('[scheduler]', e);
  } finally {
    running = false;
  }
}

// ---------- login (token based, so the page can also be hosted on another domain) ----------
const APP_USER = process.env.APP_USER || '';
const APP_PASSWORD = process.env.APP_PASSWORD || '';
const AUTH_ENABLED = Boolean(APP_USER && APP_PASSWORD);
const SECRET = process.env.SESSION_SECRET || crypto.createHash('sha256').update(`es:${APP_USER}:${APP_PASSWORD}`).digest('hex');
const TOKEN_DAYS = 7;

const hmac = (s) => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');
const sameText = (a, b) => {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
};
function makeToken(user) {
  const payload = Buffer.from(JSON.stringify({ u: user, exp: Date.now() + TOKEN_DAYS * 86400000 })).toString('base64url');
  return `${payload}.${hmac(payload)}`;
}
function checkToken(token) {
  const [payload, sig] = String(token || '').split('.');
  if (!payload || !sig || !sameText(sig, hmac(payload))) return false;
  try {
    return JSON.parse(Buffer.from(payload, 'base64url').toString()).exp > Date.now();
  } catch {
    return false;
  }
}
const failedLogins = new Map(); // ip -> { count, until }

// ---------- web app ----------
const app = express();
app.set('trust proxy', 1);

const ALLOWED = (process.env.ALLOWED_ORIGINS || '*').split(',').map((s) => s.trim()).filter(Boolean);
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && (ALLOWED.includes('*') || ALLOWED.includes(origin))) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
    res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json({ limit: '2mb' }));

// For uptime pingers (keeps free hosting awake). No login needed.
app.get('/health', (req, res) => res.json({ ok: true, time: new Date().toISOString() }));

app.get('/api/config', (req, res) => {
  res.json({
    authEnabled: AUTH_ENABLED, maxFiles: MAX_FILES, maxTotalMB: MAX_TOTAL_MB, maxRecipients: MAX_RECIPIENTS,
    maxTogether: MAX_TOGETHER, waMaxPerJob: WA_MAX_PER_JOB, waDailyLimit: wa.DAILY_LIMIT,
    waDefaultCountryCode: process.env.WA_DEFAULT_COUNTRY_CODE || '91',
    senders: SENDERS,
    defaultSenderName: DEFAULT_SENDER.name,
  });
});

app.post('/api/login', (req, res) => {
  if (!AUTH_ENABLED) return res.json({ token: '' });
  const ip = req.ip;
  const rec = failedLogins.get(ip);
  if (rec && rec.until > Date.now()) {
    return res.status(429).json({ error: 'Too many wrong attempts. Try again in 15 minutes.' });
  }
  const { username, password } = req.body || {};
  if (sameText(username || '', APP_USER) && sameText(password || '', APP_PASSWORD)) {
    failedLogins.delete(ip);
    return res.json({ token: makeToken(APP_USER) });
  }
  const count = (rec ? rec.count : 0) + 1;
  failedLogins.set(ip, { count, until: count >= 10 ? Date.now() + 15 * 60000 : 0 });
  res.status(401).json({ error: 'Wrong username or password.' });
});

app.use('/api', (req, res, next) => {
  if (!AUTH_ENABLED) return next();
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (checkToken(token)) return next();
  res.status(401).json({ error: 'Please log in.' });
});

app.get('/api/emails', (req, res) => res.json(jobs.map(publicJob)));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_TOTAL_MB * 1024 * 1024, files: MAX_FILES, fieldSize: 5 * 1024 * 1024 },
});
const UPLOAD_ERRORS = {
  LIMIT_FILE_SIZE: `A file is larger than ${MAX_TOTAL_MB} MB.`,
  LIMIT_FILE_COUNT: `You can attach at most ${MAX_FILES} files.`,
  LIMIT_FIELD_VALUE: 'The message is too long.',
};

app.post('/api/emails', (req, res) => {
  upload.array('attachments', MAX_FILES)(req, res, async (uploadErr) => {
    if (uploadErr) {
      return res.status(400).json({ field: 'attachments', error: UPLOAD_ERRORS[uploadErr.code] || uploadErr.message });
    }
    const files = req.files || [];
    const result = req.body.channel === 'whatsapp'
      ? validateWhatsAppRequest(req.body, files)
      : validateEmailRequest(req.body, files);
    if (result.error) return res.status(400).json(result);
    const { job, sendNow } = result;

    // Stop accidental double submits: same channel + text + recipients + time.
    const key = (j) => [j.channel || 'email', j.subject, [...j.to].sort().join(',')].join('|');
    const twin = jobs.find((j) => ['pending', 'sending'].includes(j.status) && key(j) === key(job) &&
      Math.abs(Date.parse(j.sendAt) - Date.parse(job.sendAt)) < 60 * 1000);
    if (twin) {
      return res.status(409).json({ field: job.channel === 'whatsapp' ? 'body' : 'subject', error: 'This same message is already scheduled for this time.' });
    }

    jobs.push(job);
    await persist(job);
    if (sendNow) processDueJobs();
    res.status(201).json(publicJob(job));
  });
});

// Stop every scheduled and running job at once.
app.post('/api/emails/stop-all', async (req, res) => {
  let cancelled = 0;
  let stopping = 0;
  for (const job of jobs) {
    if (job.status === 'pending') {
      markCancelled(job);
      cancelled++;
      await persist(job);
    } else if (job.status === 'sending') {
      job.cancelRequested = true;
      stopping++;
    }
  }
  res.json({ cancelled, stopping });
});

app.delete('/api/emails/:id', async (req, res) => {
  const job = jobs.find((j) => j.id === req.params.id);
  if (!job) return res.status(404).json({ error: 'Not found' });
  if (job.status === 'pending') {
    markCancelled(job);
    await persist(job);
  } else if (job.status === 'sending') {
    job.cancelRequested = true; // stops before the next recipient
  } else {
    jobs = jobs.filter((j) => j.id !== job.id);
    await store.remove(job.id).catch((e) => console.error('[store]', e.message));
  }
  res.json({ ok: true });
});

app.get('/api/usage', (req, res) => res.json(usage()));

app.get('/api/status', async (req, res) => {
  try {
    await transporter.verify();
    res.json({ smtp: 'ok', from: FROM });
  } catch (e) {
    res.json({ smtp: 'error', error: e.message, from: FROM });
  }
});

// ---------- saved templates (named recipient lists + optional subject/message) ----------
const TEMPLATES_FILE = path.join(process.env.DATA_DIR || path.join(__dirname, 'data'), 'templates.json');
const MAX_TEMPLATES = 100;
let templates = [];
try { templates = JSON.parse(fs.readFileSync(TEMPLATES_FILE, 'utf8')); } catch { templates = []; }
function saveTemplates() {
  fs.mkdirSync(path.dirname(TEMPLATES_FILE), { recursive: true });
  const tmp = TEMPLATES_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(templates));
  fs.renameSync(tmp, TEMPLATES_FILE);
}
function cleanTemplate(t, i) {
  const where = `Template ${i + 1}`;
  if (!t || typeof t !== 'object') throw new Error(`${where} is not valid.`);
  const name = String(t.name || '').trim();
  if (!name) throw new Error(`${where}: name is required.`);
  if (name.length > 60) throw new Error(`"${name}": name is too long (max 60).`);
  const list = (v) => [...new Set((Array.isArray(v) ? v : parseList(v)).map((e) => String(e).trim().toLowerCase()).filter(Boolean))];
  const to = list(t.to);
  const cc = list(t.cc).filter((e) => !to.includes(e));
  const bcc = list(t.bcc).filter((e) => !to.includes(e) && !cc.includes(e));
  const bad = [...to, ...cc, ...bcc].filter((e) => !isValidEmail(e));
  if (bad.length) throw new Error(`"${name}": invalid email ${short(bad, 3)}`);
  if (to.length + cc.length + bcc.length > MAX_RECIPIENTS) throw new Error(`"${name}": more than ${MAX_RECIPIENTS} recipients.`);
  const subject = String(t.subject || '').slice(0, MAX_SUBJECT).replace(/[\r\n]+/g, ' ');
  const body = String(t.body || '').slice(0, 20000);
  // Optional job application details (the "Job application template" fields).
  const JOB_FIELDS = ['name', 'role', 'exp', 'skills', 'qualification', 'company', 'notice', 'phone', 'link', 'tone'];
  let job = null;
  if (t.job && typeof t.job === 'object') {
    job = {};
    for (const f of JOB_FIELDS) job[f] = String(t.job[f] || '').slice(0, 300);
    if (!job.name && !job.role && !job.skills) job = null;
  }
  return {
    id: /^[\w-]{1,40}$/.test(String(t.id || '')) ? String(t.id) : crypto.randomUUID(),
    name, to, cc, bcc, subject, body, job,
    updatedAt: t.updatedAt && !isNaN(Date.parse(t.updatedAt)) ? new Date(t.updatedAt).toISOString() : new Date().toISOString(),
  };
}
app.get('/api/templates', (req, res) => res.json(templates));
app.put('/api/templates', (req, res) => {
  try {
    const incoming = (req.body && req.body.templates) || [];
    if (!Array.isArray(incoming)) throw new Error('Expected a list of templates.');
    if (incoming.length > MAX_TEMPLATES) throw new Error(`At most ${MAX_TEMPLATES} templates.`);
    const cleaned = incoming.map(cleanTemplate);
    const names = cleaned.map((t) => t.name.toLowerCase());
    const dupName = names.find((n, i) => names.indexOf(n) !== i);
    if (dupName) throw new Error(`Two templates are named "${dupName}". Use different names.`);
    templates = cleaned;
    saveTemplates();
    res.json(templates);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ---------- WhatsApp ----------
app.get('/api/wa/status', (req, res) => res.json(wa.getStatus()));
app.post('/api/wa/connect', async (req, res) => {
  await wa.start();
  res.json(wa.getStatus());
});
app.post('/api/wa/pair', async (req, res) => {
  try {
    res.json(await wa.pairingCode((req.body || {}).phone));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
app.post('/api/wa/logout', async (req, res) => {
  await wa.logout();
  res.json(wa.getStatus());
});

// ---------- start ----------
(async () => {
  const where = await store.init(() => jobs);
  jobs = await store.loadAll();
  for (const j of jobs) {
    if (j.status === 'sending') { // server stopped mid-send: continue where it left off
      j.status = 'pending';
      await persist(j);
    }
  }
  app.listen(PORT, () => {
    console.log(`Email scheduler running on http://localhost:${PORT} (storage: ${where}, login: ${AUTH_ENABLED ? 'on' : 'OFF'})`);
    if (!process.env.SMTP_USER || !process.env.SMTP_PASS) {
      console.warn('WARNING: SMTP_USER / SMTP_PASS are not set. Copy .env.example to .env and fill them in.');
    }
  });
  wa.autoStart();
  setInterval(processDueJobs, CHECK_EVERY_MS);
  processDueJobs();
})().catch((e) => {
  console.error('Failed to start:', e.message);
  process.exit(1);
});
