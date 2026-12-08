// Job finder: reads job-alert emails from the user's Gmail, scores each job against their profile,
// spots replies to applications sent from this app, and sends a short daily summary.
const crypto = require('crypto');
const config = require('../../config');
const db = require('../../db');
const auth = require('../../auth');
const mailer = require('../mailer');
const wa = require('../whatsapp');
const mailbox = require('./mailbox');
const hrContacts = require('../hrContacts');
const documents = require('../documents');
const { parseAlert } = require('./parsers');
const { scoreJob } = require('./matcher');
const { str } = require('../../lib/validate');

const CHECK_EVERY_MS = 60 * 60 * 1000; // each user's Gmail is read once an hour
const LOOP_EVERY_MS = 5 * 60 * 1000;
const MAX_CHECKS_PER_LOOP = 3;
const KEEP_PROCESSED_IDS = 500;
const KEEP_POSTS_DAYS = 30;
const MAX_LIST = 40;
const HR_SCAN_EVERY_MS = 24 * 60 * 60 * 1000; // the 180-day look for recruiters in Gmail runs once a day
const HR_SCAN_DAYS = 180;

const checking = new Set();

// ---------- settings ----------
const DEFAULTS = {
  enabled: false, gmail: '', passEnc: '', keywords: [], cities: [], exclude: [], experienceYears: null, remoteOk: true,
  reportTime: '09:00', reportVia: 'whatsapp', lastCheckAt: null, lastError: null, lastReportDay: null, processedIds: [], resumeName: '',
};
const settingsOf = (uid) => ({ ...DEFAULTS, ...(db.get(db.C.JOB_FINDER, uid) || {}), id: uid, userId: uid });

function publicSettings(uid) {
  const { passEnc, processedIds, userId, id, ...rest } = settingsOf(uid);
  return { ...rest, hasPassword: !!passEnc };
}

const cleanList = (value, max = MAX_LIST) => [...new Set((Array.isArray(value) ? value : String(value || '').split(','))
  .map((item) => str(item, 60).trim().toLowerCase()).filter((item) => item.length >= 2))].slice(0, max);

// Validates the form; keeps the saved app password when the field is left empty.
function cleanSettings(input, previous) {
  const gmail = str(input.gmail, 120).trim().toLowerCase();
  if (gmail && !/^[^\s@]+@(gmail\.com|googlemail\.com)$/.test(gmail)) throw new Error('Use a Gmail address (…@gmail.com).');
  const password = str(input.password, 64).replace(/\s+/g, '');
  if (password && !/^[a-z]{16}$/i.test(password)) throw new Error('The Gmail App Password has 16 letters (spaces are fine).');
  const reportTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(input.reportTime) ? input.reportTime : previous.reportTime;
  const years = input.experienceYears === '' || input.experienceYears === null || input.experienceYears === undefined ? null : Number(input.experienceYears);
  if (years !== null && !(Number.isFinite(years) && years >= 0 && years <= 50)) throw new Error('Experience must be between 0 and 50 years.');
  const next = {
    ...previous,
    enabled: !!input.enabled, gmail,
    passEnc: password ? auth.encrypt(password) : (gmail === previous.gmail ? previous.passEnc : ''),
    keywords: cleanList(input.keywords), cities: cleanList(input.cities, 15), exclude: cleanList(input.exclude, 25),
    experienceYears: years, remoteOk: input.remoteOk !== false, reportTime,
    reportVia: ['whatsapp', 'email', 'off'].includes(input.reportVia) ? input.reportVia : previous.reportVia,
    updatedAt: new Date().toISOString(),
  };
  if (next.enabled && (!next.gmail || !next.passEnc)) throw new Error('Add your Gmail address and App Password to turn the Job finder on.');
  if (next.enabled && !next.keywords.length) throw new Error('Add at least one keyword (a role or skill you want).');
  return next;
}

const profileOf = (s) => ({ keywords: s.keywords, cities: s.cities, exclude: s.exclude, experienceYears: s.experienceYears, remoteOk: s.remoteOk });
const accountOf = (s) => ({ email: s.gmail, password: auth.decrypt(s.passEnc) });

// Stable id per user + portal + job, so the same job is stored once.
const postId = (uid, portal, externalId) => crypto.createHash('sha1').update(`${uid}|${portal}|${externalId}`).digest('hex').slice(0, 24);
const dupKey = (job) => `${job.title} ${job.company}`.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function toPosts(uid, alerts, profile) {
  const byId = new Map();
  const seenTitles = new Set(); // the same job from two portals shows once
  for (const alert of alerts) {
    for (const job of parseAlert(alert)) {
      const id = postId(uid, job.portal, job.externalId);
      const key = dupKey(job);
      if (byId.has(id) || seenTitles.has(key)) continue;
      seenTitles.add(key);
      const result = scoreJob(job, profile);
      byId.set(id, { id, userId: uid, ...job, dupKey: key, score: result.score, matched: result.matched, reasons: result.reasons, scam: result.scam, excluded: result.excluded });
    }
  }
  return [...byId.values()];
}

// ---------- replies to applications sent from this app ----------
async function recordReplies(uid, replies) {
  const changed = [];
  const fresh = [];
  for (const reply of replies) {
    const job = db.get(db.C.JOBS, reply.jobId);
    if (!job || job.userId !== uid) continue;
    job.replies = job.replies || [];
    if (job.replies.some((r) => r.messageId === reply.messageId)) continue;
    job.replies.push({ messageId: reply.messageId, from: str(reply.from, 200), subject: str(reply.subject, 200), at: new Date(reply.date).toISOString(), index: reply.index });
    changed.push(job);
    fresh.push({ job, reply });
  }
  await db.putMany(db.C.JOBS, changed);
  // Applications sent from a Job finder post: the post becomes 'replied' (one call for all).
  const postIds = [...new Set(fresh.map(({ job }) => job.jobPostId).filter(Boolean))];
  if (postIds.length) await db.setJobPostsStatus(uid, postIds, 'replied');
  return fresh;
}

// Sends a short text to the user: WhatsApp to their own linked number, or an email to themselves.
async function notify(uid, via, text, subject) {
  const user = auth.getUser(uid);
  if (!user) return false;
  if (via === 'whatsapp') {
    const me = wa.getStatus(uid).me;
    if (!wa.isConnected(uid) || !me) return false;
    const result = await wa.sendTo(uid, me.id, text, []);
    return result.ok;
  }
  if (via === 'email') {
    const ctx = await mailer.contextFor(user);
    if (mailer.remaining(ctx) < 1) return false;
    await ctx.transport.sendMail({ from: ctx.from({}), to: user.email, subject, text });
    await mailer.addUsed(ctx.quotaKey, 1);
    return true;
  }
  return false;
}

// HR addresses found in alerts ('alert') and recruiters in Gmail matched to the user's companies ('gmail'),
// saved with one call. Companies come from one query, only when there are senders to match.
async function learnHrContacts(uid, posts, hrSenders) {
  const fromAlerts = posts.filter((post) => post.hrEmail).map((post) => ({ company: post.company, email: post.hrEmail, source: 'alert' }));
  const companies = hrSenders.length ? await db.jobPostCompanies(uid) : [];
  const fromGmail = hrContacts.matchSenders(hrSenders, companies).map((match) => ({ ...match, source: 'gmail' }));
  await hrContacts.rememberMany(uid, [...fromAlerts, ...fromGmail]);
}

// ---------- one check for one user ----------
async function check(uid) {
  if (checking.has(uid)) return { busy: true };
  const settings = settingsOf(uid);
  if (!settings.gmail || !settings.passEnc) throw new Error('Add your Gmail address and App Password first.');
  checking.add(uid);
  try {
    const skipIds = new Set(settings.processedIds);
    const hrDue = !settings.hrScanAt || Date.now() - Date.parse(settings.hrScanAt) >= HR_SCAN_EVERY_MS;
    const { alerts, replies, hrSenders = [] } = await mailbox.scan(accountOf(settings), { days: settings.lastCheckAt ? 2 : 7, skipIds, hrDays: hrDue ? HR_SCAN_DAYS : 0 });
    const posts = toPosts(uid, alerts, profileOf(settings));
    const added = await db.upsertJobPosts(posts);
    await learnHrContacts(uid, posts, hrSenders);
    const newReplies = await recordReplies(uid, replies);
    const fresh = settingsOf(uid); // re-read: the user may have saved settings meanwhile
    fresh.processedIds = [...alerts.map((a) => a.messageId).filter(Boolean), ...fresh.processedIds].slice(0, KEEP_PROCESSED_IDS);
    fresh.lastCheckAt = new Date().toISOString();
    fresh.lastError = null;
    if (hrDue) fresh.hrScanAt = fresh.lastCheckAt;
    await db.put(db.C.JOB_FINDER, fresh);
    for (const { job, reply } of newReplies) {
      const text = `📩 Reply received!\n${reply.from}\n"${str(reply.subject, 120)}"\n(for: ${str(job.subject, 80)})`;
      await notify(uid, fresh.reportVia === 'off' ? 'whatsapp' : fresh.reportVia, text, `Reply received: ${reply.subject}`).catch(() => false);
    }
    return { alerts: alerts.length, jobs: posts.length, added, replies: newReplies.length };
  } catch (error) {
    const failed = settingsOf(uid);
    failed.lastError = error.message;
    failed.lastCheckAt = new Date().toISOString();
    await db.put(db.C.JOB_FINDER, failed);
    throw error;
  } finally {
    checking.delete(uid);
  }
}

// Re-scores the user's saved jobs after they change keywords / cities (one read, one write).
async function rescore(uid) {
  const profile = profileOf(settingsOf(uid));
  const posts = await db.jobPostsForScoring(uid);
  await db.updateJobPostScores(posts.map((post) => {
    const r = scoreJob(post, profile);
    return { id: post.id, score: r.score, matched: r.matched, reasons: r.reasons, scam: r.scam, excluded: r.excluded };
  }));
}

// ---------- daily summary ----------
const localNow = () => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: config.APP_TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
    .formatToParts(new Date()).map(({ type, value }) => [type, value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
};

function summaryText(user, stats, sentEmails, replies) {
  const lines = [`☀️ Good morning ${String(user.name || '').split(' ')[0]}! Your job summary (last 24 hours):`, '',
    `• New jobs found: ${stats.found}`, `• Strong matches (70%+): ${stats.strong}`, `• Emails sent: ${sentEmails}`, `• Replies received: ${replies}`];
  if (stats.top && stats.top.length) {
    lines.push('', 'Top matches:');
    stats.top.forEach((job, i) => lines.push(`${i + 1}. ${job.title} – ${job.company} (${job.score}%)\n${job.url}`));
  }
  lines.push('', 'Open the app → Job finder to apply.');
  return lines.join('\n');
}

async function sendDueReports() {
  const { day, time } = localNow();
  const due = db.find(db.C.JOB_FINDER, (s) => s.enabled && s.reportVia !== 'off' && s.lastReportDay !== day && time >= (s.reportTime || '09:00'));
  if (!due.length) return;
  const since = new Date(Date.now() - 24 * 3600 * 1000);
  const stats = await db.jobPostStatsFor(due.map((s) => s.userId), since); // one query for everyone due
  const sinceIso = since.toISOString();
  const recentJobs = db.find(db.C.JOBS, (job) => job.sentAt && job.sentAt >= sinceIso && job.channel !== 'whatsapp');
  for (const settings of due) {
    const user = auth.getUser(settings.userId);
    if (!user || user.active === false) continue;
    const mine = recentJobs.filter((job) => job.userId === user.id);
    const replies = db.find(db.C.JOBS, (job) => job.userId === user.id && (job.replies || []).some((r) => r.at >= sinceIso)).length;
    const text = summaryText(user, stats.get(user.id) || { found: 0, strong: 0, top: [] }, mine.reduce((n, job) => n + (job.done || job.to.length), 0), replies);
    const sent = await notify(user.id, settings.reportVia, text, 'Your daily job summary').catch(() => false);
    await db.put(db.C.JOB_FINDER, { ...settingsOf(user.id), lastReportDay: day, lastError: sent ? settingsOf(user.id).lastError : `Daily summary not sent: ${settings.reportVia === 'whatsapp' ? 'WhatsApp is not connected' : 'email is not set up'}.` });
  }
}

// ---------- background loop ----------
async function loop() {
  const now = Date.now();
  const due = db.find(db.C.JOB_FINDER, (s) => s.enabled && s.gmail && s.passEnc && (!s.lastCheckAt || now - Date.parse(s.lastCheckAt) >= CHECK_EVERY_MS))
    .filter((s) => { const user = auth.getUser(s.userId); return user && user.active !== false; })
    .sort((a, b) => String(a.lastCheckAt || '').localeCompare(String(b.lastCheckAt || '')))
    .slice(0, MAX_CHECKS_PER_LOOP);
  for (const s of due) await check(s.userId).catch(() => { /* saved in lastError */ });
  await sendDueReports().catch((error) => console.error('[jobfinder] report:', error.message));
}

let started = false;
function start() {
  if (started) return;
  started = true;
  setInterval(() => { loop().catch((error) => console.error('[jobfinder]', error.message)); }, LOOP_EVERY_MS);
  setInterval(() => { db.deleteOldJobPosts(new Date(Date.now() - KEEP_POSTS_DAYS * 86400000)).catch(() => {}); }, 12 * 3600 * 1000);
}

// Removes everything of a deleted account (Job finder data, saved documents with their files, HR contacts).
async function forgetUser(uid) {
  await Promise.all([db.del(db.C.JOB_FINDER, uid), db.deleteJobPostsOf(uid), documents.forgetUser(uid), hrContacts.forgetUser(uid)]);
}

module.exports = { start, check, rescore, settingsOf, publicSettings, cleanSettings, forgetUser, testAccount: mailbox.testAccount, accountOf };
