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
const { scoreJob, SCORE_VERSION } = require('./matcher');
const { addToLearning, learnKindFor } = require('./learning');
const { str } = require('../../lib/validate');
const { companyKey } = require('../../lib/hrEmail');
const { addDays, dayStart, lastDayKeys, localTime } = require('../../lib/dates');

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
  instantAlert: false, instantThreshold: 85, lastSeenAt: null, lastReminderDay: null, learning: null, lastOkAt: null,
};
const settingsOf = (uid) => ({ ...DEFAULTS, ...(db.get(db.C.JOB_FINDER, uid) || {}), id: uid, userId: uid });

function publicSettings(uid) {
  const { passEnc, processedIds, userId, id, learning, lastReminderDay, ...rest } = settingsOf(uid);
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
  const threshold = input.instantThreshold === undefined || input.instantThreshold === null || input.instantThreshold === '' ? previous.instantThreshold : Number(input.instantThreshold);
  if (!(Number.isInteger(threshold) && threshold >= 60 && threshold <= 100)) throw new Error('Instant alert score must be a whole number from 60 to 100.');
  const next = {
    ...previous,
    enabled: !!input.enabled, gmail,
    passEnc: password ? auth.encrypt(password) : (gmail === previous.gmail ? previous.passEnc : ''),
    keywords: cleanList(input.keywords), cities: cleanList(input.cities, 15), exclude: cleanList(input.exclude, 25),
    experienceYears: years, remoteOk: input.remoteOk !== false, reportTime,
    reportVia: ['whatsapp', 'email', 'off'].includes(input.reportVia) ? input.reportVia : previous.reportVia,
    instantAlert: input.instantAlert === undefined ? !!previous.instantAlert : input.instantAlert === true || input.instantAlert === 'true',
    instantThreshold: threshold,
    updatedAt: new Date().toISOString(),
  };
  if (next.enabled && (!next.gmail || !next.passEnc)) throw new Error('Add your Gmail address and App Password to turn the Job finder on.');
  if (next.enabled && !next.keywords.length) throw new Error('Add at least one keyword (a role or skill you want).');
  return next;
}

const profileOf = (s) => ({ keywords: s.keywords, cities: s.cities, exclude: s.exclude, experienceYears: s.experienceYears, remoteOk: s.remoteOk, learning: s.learning });
const accountOf = (s) => ({ email: s.gmail, password: auth.decrypt(s.passEnc) });

// Stable id per user + portal + job, so the same job is stored once.
const postId = (uid, portal, externalId) => crypto.createHash('sha1').update(`${uid}|${portal}|${externalId}`).digest('hex').slice(0, 24);
// The city of a job: the first part of its location, normalized ("Mumbai, Maharashtra" -> "mumbai").
const cityOf = (location) => String(location || '').split(/[,/|(]/)[0].toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// The same job on two portals has the same normalized title + company + city: one card, the others in alsoOn.
// No company name = no group (null): such posts are never merged.
const groupKeyOf = (job) => {
  const company = companyKey(job.company);
  if (!company) return null;
  return `${String(job.title || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}|${company}|${cityOf(job.location)}`;
};
// Everything scoring adds to a post.
const scoreFields = (job, profile) => {
  const r = scoreJob(job, profile);
  return {
    score: r.score, matched: r.matched, reasons: r.reasons, scam: r.scam, excluded: r.excluded,
    salaryLpa: r.salaryLpa, seniority: r.seniority, groupKey: groupKeyOf(job), scoreVersion: SCORE_VERSION,
  };
};

function toPosts(uid, alerts, profile) {
  const byId = new Map();
  const byGroup = new Map(); // the same job from two portals shows once, with a link to the other portal
  for (const alert of alerts) {
    for (const job of parseAlert(alert)) {
      const id = postId(uid, job.portal, job.externalId);
      if (byId.has(id)) continue;
      const key = groupKeyOf(job);
      const first = key ? byGroup.get(key) : null;
      // Another portal's copy of the same job becomes a link. A second listing on the SAME portal (other id)
      // is a different post and is kept.
      if (first && first.portal !== job.portal) {
        const samePortal = first.alsoOn.find((link) => link.portal === job.portal);
        if (!samePortal) { first.alsoOn.push({ portal: job.portal, url: job.url }); continue; }
        if (samePortal.url === job.url) continue;
      }
      const post = { id, userId: uid, ...job, alsoOn: [], ...scoreFields(job, profile) };
      byId.set(id, post);
      if (key && !first) byGroup.set(key, post);
    }
  }
  return [...byId.values()];
}

// Posts whose job is already saved from another portal are not added again: their link is appended to the
// saved post's alsoOn instead (one read, one bulk write). Returns the posts still to save.
async function mergeWithSaved(uid, posts) {
  const saved = await db.jobPostsByGroupKeys(uid, [...new Set(posts.map((post) => post.groupKey).filter(Boolean))]);
  const savedByGroup = new Map();
  saved.forEach((doc) => savedByGroup.set(doc.groupKey, [...(savedByGroup.get(doc.groupKey) || []), doc]));
  const toSave = [];
  const links = [];
  for (const post of posts) {
    const owners = post.groupKey ? savedByGroup.get(post.groupKey) || [] : [];
    if (!owners.length || owners.some((owner) => owner.id === post.id)) { toSave.push(post); continue; }
    // Only a saved post from ANOTHER portal can take this one as a link, and only when it does not already link
    // a different listing of this portal (that would be a second, separate job).
    const owner = owners.find((candidate) => candidate.portal !== post.portal
      && !(candidate.alsoOn || []).some((link) => link.portal === post.portal && link.url !== post.url));
    if (!owner) { toSave.push(post); continue; }
    const known = new Set([owner.portal, ...(owner.alsoOn || []).map((link) => link.portal)]);
    const extra = [{ portal: post.portal, url: post.url }, ...post.alsoOn].filter((link) => !known.has(link.portal));
    if (extra.length) links.push({ id: owner.id, alsoOn: extra });
  }
  await db.addJobPostLinks(links);
  return toSave;
}

const channelOf = (settings) => (settings.reportVia === 'off' ? 'whatsapp' : settings.reportVia);

// One message with the best new posts of a check (score >= the user's threshold, max 5), if turned on.
async function sendInstantAlert(uid, settings, newPosts) {
  if (!settings.instantAlert) return false;
  const threshold = settings.instantThreshold || DEFAULTS.instantThreshold;
  const best = newPosts.filter((post) => !post.excluded && !post.scam && post.score >= threshold).sort((a, b) => b.score - a.score).slice(0, 5);
  if (!best.length) return false;
  const lines = [`🔥 ${best.length} new strong job match${best.length === 1 ? '' : 'es'}:`, ''];
  best.forEach((post, index) => lines.push(`${index + 1}. ${post.title} – ${post.company} (${post.score}%)\n${post.url}`));
  lines.push('', 'Open the app → Job finder to apply.');
  return notify(uid, channelOf(settings), lines.join('\n'), 'New strong job matches').catch(() => false);
}

// ---------- replies to applications sent from this app ----------
const REPLY_MOVES_FROM = ['new', 'applied', 'ignored'];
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
  // Applications sent from a Job finder post: the post becomes 'replied' (one call for all), but only from an
  // earlier stage — a post already in Replied / Interview / Offer / Rejected keeps its stage.
  const postIds = [...new Set(fresh.map(({ job }) => job.jobPostId).filter(Boolean))];
  if (postIds.length) await db.setJobPostsStatus(uid, postIds, 'replied', { onlyFrom: REPLY_MOVES_FROM });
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
const MAX_SCAN_DAYS = 14;
// How many days of Gmail to read: 7 the first time, else back to the last SUCCESSFUL check (lastOkAt, not
// lastCheckAt which failed checks also set) plus a day, at least 2 and at most 14, so no alert is missed.
function scanDaysFor(settings) {
  const since = Date.parse(settings.lastOkAt || '');
  if (!Number.isFinite(since)) return settings.lastCheckAt && !settings.lastError ? 2 : 7;
  return Math.min(MAX_SCAN_DAYS, Math.max(2, Math.ceil((Date.now() - since) / 86400000) + 1));
}

async function check(uid) {
  if (checking.has(uid)) return { busy: true };
  const settings = settingsOf(uid);
  if (!settings.gmail || !settings.passEnc) throw new Error('Add your Gmail address and App Password first.');
  checking.add(uid);
  try {
    const skipIds = new Set(settings.processedIds);
    const hrDue = !settings.hrScanAt || Date.now() - Date.parse(settings.hrScanAt) >= HR_SCAN_EVERY_MS;
    const { alerts, replies, hrSenders = [] } = await mailbox.scan(accountOf(settings), { days: scanDaysFor(settings), skipIds, hrDays: hrDue ? HR_SCAN_DAYS : 0 });
    const posts = toPosts(uid, alerts, profileOf(settings));
    const addedIds = new Set(await db.upsertJobPosts(await mergeWithSaved(uid, posts)));
    const added = addedIds.size;
    await learnHrContacts(uid, posts, hrSenders);
    const newReplies = await recordReplies(uid, replies);
    const fresh = settingsOf(uid); // re-read: the user may have saved settings meanwhile
    fresh.processedIds = [...alerts.map((a) => a.messageId).filter(Boolean), ...fresh.processedIds].slice(0, KEEP_PROCESSED_IDS);
    fresh.lastCheckAt = new Date().toISOString();
    fresh.lastOkAt = fresh.lastCheckAt;
    fresh.lastError = null;
    if (hrDue) fresh.hrScanAt = fresh.lastCheckAt;
    await db.put(db.C.JOB_FINDER, fresh);
    for (const { job, reply } of newReplies) {
      const text = `📩 Reply received!\n${reply.from}\n"${str(reply.subject, 120)}"\n(for: ${str(job.subject, 80)})`;
      await notify(uid, channelOf(fresh), text, `Reply received: ${reply.subject}`).catch(() => false);
    }
    const alerted = await sendInstantAlert(uid, fresh, posts.filter((post) => addedIds.has(post.id)));
    return { alerts: alerts.length, jobs: posts.length, added, replies: newReplies.length, instantAlert: alerted };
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
  await db.updateJobPostScores(posts.map((post) => ({ id: post.id, ...scoreFields(post, profile) })));
  return posts.length;
}

// Upgrade of posts scored by an older matcher (SCORE_VERSION in matcher.js): rescores each such user, one at a
// time with a short pause (small server). Rescore writes the current scoreVersion, so later starts find nothing
// to do until the version is raised again.
async function upgradeOldPosts({ pauseMs = 2000 } = {}) {
  const userIds = await db.usersWithOldJobPosts(SCORE_VERSION);
  let postCount = 0;
  for (const [index, uid] of userIds.entries()) {
    if (index) await new Promise((resolve) => setTimeout(resolve, pauseMs));
    postCount += await rescore(uid); // sequential on purpose: one user's posts in memory at a time
  }
  if (userIds.length) console.log(`[jobfinder] upgraded ${postCount} old job posts of ${userIds.length} users`);
  return { users: userIds.length, posts: postCount };
}

// ---------- user actions on posts (status, notes, interview / follow-up dates) ----------
// Feeds the learning counters from status changes [{ post (as it was), status (new) }]: one settings write.
async function recordLearning(uid, changes) {
  const learning = addToLearning(settingsOf(uid).learning, changes);
  if (learning) await db.put(db.C.JOB_FINDER, { ...settingsOf(uid), learning });
}

// Stages the Tracker owns: bulk actions from the job list never change them (the Tracker moves them one by one).
const TRACKED_STATUSES = ['replied', 'interview', 'offer', 'rejected'];

// Sets one status on many of the user's posts: one read (for learning), one updateMany. Returns how many matched.
async function setPostsStatus(uid, ids, status) {
  const before = (await db.jobPostsByIds(uid, ids)).filter((post) => !TRACKED_STATUSES.includes(post.status));
  if (!before.length) return 0;
  const updated = await db.setJobPostsStatus(uid, before.map((post) => post.id), status, { learnedAs: learnKindFor(status) });
  await recordLearning(uid, before.map((post) => ({ post, status })));
  return updated;
}

// Changes one post: { status?, notes?, interviewAt?, followUpAt? }. Returns the updated post or null.
async function updatePost(uid, id, changes) {
  const result = await db.updateJobPost(uid, id, changes.status ? { ...changes, learnedAs: learnKindFor(changes.status) } : changes);
  if (!result) return null;
  if (changes.status) await recordLearning(uid, [{ post: result.before, status: changes.status }]);
  return result.after;
}

// ---------- reading posts ----------
// The shape the app gets: internal fields removed, tracker fields always present, isNew against lastSeenAt
// (everything is new before the first visit; compared with createdAt = when the app saved the post, so jobs
// saved after the visit are new even when their alert email is older), hrEmail suggested from saved contacts.
function publicPosts(uid, posts, lastSeenAt) {
  return hrContacts.withHrEmails(uid, posts.map(({ userId, dupKey, groupKey, learnedAs, claimedAt, claimToken, ...post }) => ({
    ...post,
    salaryLpa: post.salaryLpa || null, seniority: post.seniority || null, alsoOn: post.alsoOn || [], notes: post.notes || '',
    interviewAt: post.interviewAt || null, followUpAt: post.followUpAt || null, statusAt: post.statusAt || null,
    isNew: !lastSeenAt || String(post.createdAt || post.receivedAt || '') > lastSeenAt,
  })));
}
const publicPost = (uid, post) => publicPosts(uid, [post], settingsOf(uid).lastSeenAt)[0];

const TOP_COUNT = 10;
const TOP_MIN_SCORE = 60;
// The post list. view 'top': the best new posts of the last 24 hours (72 hours when fewer than 3).
async function listPosts(uid, options, view) {
  const { lastSeenAt } = settingsOf(uid);
  let result;
  if (view === 'top') {
    const topSince = (hours) => db.findJobPosts(uid, {
      status: 'new', minScore: TOP_MIN_SCORE, hideExcluded: true, since: new Date(Date.now() - hours * 3600000), pageSize: TOP_COUNT,
    });
    result = await topSince(24);
    if (result.items.length < 3) result = await topSince(72);
  } else {
    result = await db.findJobPosts(uid, options);
  }
  return { ...result, lastSeenAt: lastSeenAt || null, items: publicPosts(uid, result.items, lastSeenAt) };
}

// Remembers when the user last looked at the list (posts received later show as new).
async function markSeen(uid) {
  const lastSeenAt = new Date().toISOString();
  await db.put(db.C.JOB_FINDER, { ...settingsOf(uid), lastSeenAt });
  return { lastSeenAt };
}

const TRACKER_COLUMNS = ['applied', 'replied', 'interview', 'offer', 'rejected'];
const TRACKER_MAX = 50;
// Application tracker board: one aggregate (max 50 per column, only the fields the board needs, full counts),
// newest status change first.
async function tracker(uid) {
  const { posts, counts } = await db.jobPostsInStatuses(uid, TRACKER_COLUMNS, TRACKER_MAX);
  const columns = Object.fromEntries(TRACKER_COLUMNS.map((status) => [status, []]));
  publicPosts(uid, posts, settingsOf(uid).lastSeenAt).forEach((post) => columns[post.status].push(post));
  return { columns, counts };
}

// Numbers for the stats page over the last `days` local days: one aggregate query.
async function stats(uid, days) {
  const dayKeys = lastDayKeys(days);
  const row = await db.jobPostActivity(uid, dayStart(dayKeys[0]), config.APP_TZ);
  const foundByDay = new Map((row.found || []).map((item) => [item._id, item.n]));
  const appliedByDay = new Map((row.applied || []).map((item) => [item._id, item.n]));
  const totals = (row.totals || [])[0] || { applied: 0, replied: 0, interviews: 0, offers: 0 };
  return {
    days,
    perDay: dayKeys.map((date) => ({ date, found: foundByDay.get(date) || 0, applied: appliedByDay.get(date) || 0 })),
    byPortal: (row.byPortal || []).map((item) => ({ portal: item._id || 'other', found: item.found, applied: item.applied, replied: item.replied })),
    replyRate: totals.applied ? Math.round((totals.replied / totals.applied) * 1000) / 1000 : 0,
    applied: totals.applied, replied: totals.replied, interviews: totals.interviews, offers: totals.offers,
    topKeywords: (row.keywords || []).map((item) => ({ keyword: item._id, applied: item.n })),
  };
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

// ---------- daily reminders: interviews tomorrow, follow-ups due today ----------
const FOLLOW_UP_REMIND_AGAIN_DAYS = 3;
function reminderText(interviews, followUps) {
  const lines = ['⏰ Job reminders for today'];
  if (interviews.length) {
    lines.push('', 'Interviews tomorrow:');
    interviews.forEach((post) => lines.push(`• ${post.title} – ${post.company} at ${localTime(new Date(post.interviewAt))}`));
    lines.push('Tip: re-read the job post, keep your resume ready and prepare 2–3 questions about the role.');
  }
  if (followUps.length) {
    lines.push('', 'Follow-ups due:');
    followUps.forEach((post) => lines.push(`• ${post.title} – ${post.company}${post.url ? `\n${post.url}` : ''}`));
    lines.push('Tip: send a short, polite email to HR asking about the status of your application.');
  }
  return lines.join('\n');
}

// Once a day per user (at their report time): one message when something is due. Candidates for all due
// users come from one query; the "sent today" marks are saved with one call.
async function sendDueReminders() {
  const { day, time } = localNow();
  const due = db.find(db.C.JOB_FINDER, (s) => s.reportVia !== 'off' && s.lastReminderDay !== day && time >= (s.reportTime || '09:00'))
    .filter((s) => { const user = auth.getUser(s.userId); return user && user.active !== false; });
  if (!due.length) return 0;
  const interviewFrom = dayStart(addDays(day, 1));
  const interviewTo = dayStart(addDays(day, 2));
  const rows = await db.jobPostReminders(due.map((s) => s.userId), { interviewFrom, interviewTo, followUpBy: new Date(interviewFrom.getTime() - 1) });
  const isTomorrow = (iso) => !!iso && iso >= interviewFrom.toISOString() && iso < interviewTo.toISOString();
  const byUser = new Map();
  rows.forEach((post) => byUser.set(post.userId, [...(byUser.get(post.userId) || []), post]));
  let sent = 0;
  const marks = [];
  const remindedFollowUps = [];
  for (const settings of due) {
    const posts = byUser.get(settings.userId) || [];
    const interviews = posts.filter((post) => isTomorrow(post.interviewAt) && !['rejected', 'ignored'].includes(post.status));
    const followUps = posts.filter((post) => post.status === 'applied' && post.followUpAt && !interviews.includes(post));
    if (!interviews.length && !followUps.length) { marks.push({ ...settingsOf(settings.userId), lastReminderDay: day }); continue; }
    const ok = await notify(settings.userId, settings.reportVia, reminderText(interviews, followUps), 'Job reminders for today').catch(() => false);
    if (ok) {
      sent += 1;
      marks.push({ ...settingsOf(settings.userId), lastReminderDay: day });
      remindedFollowUps.push(...followUps.map((post) => post.id));
    } else {
      // Not marked as done today: tried again at the next loop.
      marks.push({ ...settingsOf(settings.userId), lastError: `Job reminders not sent: ${settings.reportVia === 'whatsapp' ? 'WhatsApp is not connected' : 'email is not set up'}.` });
    }
  }
  // A follow-up that was reminded comes back in FOLLOW_UP_REMIND_AGAIN_DAYS days, not every day (one call).
  await db.setJobPostsFollowUp(null, remindedFollowUps, new Date(Date.now() + FOLLOW_UP_REMIND_AGAIN_DAYS * 86400000));
  await db.putMany(db.C.JOB_FINDER, marks);
  return sent;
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
  await sendDueReminders().catch((error) => console.error('[jobfinder] reminders:', error.message));
}

let started = false;
function start() {
  if (started) return;
  started = true;
  setInterval(() => { loop().catch((error) => console.error('[jobfinder]', error.message)); }, LOOP_EVERY_MS);
  setInterval(() => { db.deleteOldJobPosts(new Date(Date.now() - KEEP_POSTS_DAYS * 86400000)).catch(() => {}); }, 12 * 3600 * 1000);
  // Not awaited: the server keeps serving while old posts are upgraded in the background.
  setTimeout(() => { upgradeOldPosts().catch((error) => console.error('[jobfinder] upgrade:', error.message)); }, 5000).unref();
}

// Removes everything of a deleted account (Job finder data, saved documents with their files, HR contacts).
async function forgetUser(uid) {
  await Promise.all([db.del(db.C.JOB_FINDER, uid), db.deleteJobPostsOf(uid), documents.forgetUser(uid), hrContacts.forgetUser(uid)]);
}

module.exports = {
  start, check, rescore, settingsOf, publicSettings, cleanSettings, forgetUser, testAccount: mailbox.testAccount, accountOf,
  setPostsStatus, updatePost, recordLearning, listPosts, publicPost, markSeen, tracker, stats, sendDueReminders, upgradeOldPosts, TRACKER_COLUMNS,
  groupKeyOf, toPosts, mergeWithSaved, // grouping, exported for the tests
};
