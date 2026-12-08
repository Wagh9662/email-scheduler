// Reads the user's Gmail over IMAP, READ-ONLY: messages are never marked as read, moved or deleted.
// Used for two things: job-alert emails from portals, and replies to applications sent from this app.
const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const { ALERT_SENDERS } = require('./parsers');
const { PORTAL_DOMAINS, isUsableHrEmail, domainOf } = require('../../lib/hrEmail');

const MAX_ALERTS_PER_CHECK = 60; // newest first; keeps memory small on the free server
const MAX_REPLIES_PER_CHECK = 200;
const MAX_HR_ENVELOPES = 200;
const HIRING_WORDS = 'job OR opening OR hiring OR interview OR resume OR CV OR application OR vacancy';

function client({ email, password }) {
  return new ImapFlow({
    host: 'imap.gmail.com', port: 993, secure: true,
    auth: { user: email, pass: String(password).replace(/\s+/g, '') }, // app passwords are often pasted with spaces
    logger: false, socketTimeout: 60000, greetingTimeout: 20000, connectionTimeout: 20000,
  });
}

// Turns IMAP errors into a sentence the user can act on.
function explain(error) {
  const text = `${error && (error.responseText || error.message || '')}`;
  if (/AUTHENTICATIONFAILED|Invalid credentials|authentication failed/i.test(text) || (error && error.authenticationFailed)) {
    return 'Gmail login failed. Use a Gmail App Password (16 letters), not your normal password, and make sure IMAP is on in Gmail settings.';
  }
  if (/ENOTFOUND|ETIMEDOUT|ECONNREFUSED|ECONNRESET|timeout|establish connection|required time/i.test(text)) {
    return 'Could not reach Gmail right now (network). The app will try again on the next hourly check.';
  }
  return `Gmail error: ${text.slice(0, 160) || 'unknown'}`;
}

// Opens "All Mail" (found by its special-use flag, so it works in any Gmail language) in read-only mode.
async function openAllMail(imap) {
  const boxes = await imap.list();
  const all = boxes.find((box) => box.specialUse === '\\All');
  await imap.mailboxOpen(all ? all.path : 'INBOX', { readOnly: true });
}

async function withMailbox(account, work) {
  const imap = client(account);
  try {
    await imap.connect();
    await openAllMail(imap);
    return await work(imap);
  } catch (error) {
    throw new Error(explain(error));
  } finally {
    try { await imap.logout(); } catch { /* already closed */ }
  }
}

// Checks the login works. Returns how many job alerts arrived in the last 7 days.
async function testAccount(account) {
  return withMailbox(account, async (imap) => {
    const uids = await imap.search({ gmraw: `from:(${ALERT_SENDERS.join(' OR ')}) newer_than:7d` }, { uid: true });
    return { alertsLast7Days: (uids || []).length };
  });
}

// Job-alert emails newer than `days`, skipping Message-IDs already processed. Newest first.
async function readAlerts(imap, { days, skipIds }) {
  const uids = (await imap.search({ gmraw: `from:(${ALERT_SENDERS.join(' OR ')}) newer_than:${days}d` }, { uid: true })) || [];
  if (!uids.length) return [];
  // 1) envelopes only (small) to find the new ones, 2) full source only for those
  const fresh = [];
  for await (const msg of imap.fetch(uids.slice(-MAX_ALERTS_PER_CHECK), { uid: true, envelope: true }, { uid: true })) {
    const messageId = msg.envelope && msg.envelope.messageId;
    if (messageId && !skipIds.has(messageId)) fresh.push(msg.uid);
  }
  if (!fresh.length) return [];
  const alerts = [];
  for await (const msg of imap.fetch(fresh, { uid: true, source: true }, { uid: true })) {
    const mail = await simpleParser(msg.source, { skipImageLinks: true, skipTextToHtml: true });
    alerts.push({
      messageId: mail.messageId, from: (mail.from && mail.from.value[0] && mail.from.value[0].address) || '',
      subject: mail.subject || '', date: mail.date || new Date(), html: mail.html || '',
    });
  }
  return alerts.sort((x, y) => y.date - x.date);
}

// Replies to emails this app sent. Our Message-IDs look like <es.JOBID.N.RANDOM@domain>,
// so a reply's In-Reply-To / References tells which scheduled email it answers.
async function readReplies(imap, { days }) {
  const uids = (await imap.search({ gmraw: `newer_than:${days}d -from:me -in:sent` }, { uid: true })) || [];
  const replies = [];
  for await (const msg of imap.fetch(uids.slice(-MAX_REPLIES_PER_CHECK), { uid: true, envelope: true, headers: ['references'] }, { uid: true })) {
    const env = msg.envelope || {};
    const refs = `${env.inReplyTo || ''} ${msg.headers ? msg.headers.toString() : ''}`;
    const match = refs.match(/<es\.([\w-]{6,64})\.(\d+)\.\w+@/);
    if (!match) continue;
    const sender = env.from && env.from[0];
    replies.push({
      messageId: env.messageId, jobId: match[1], index: Number(match[2]), subject: env.subject || '', date: env.date || new Date(),
      from: sender ? (sender.name ? `${sender.name} <${sender.address}>` : sender.address) : '',
    });
  }
  return replies;
}

// People (not portals, not no-reply senders) who wrote about jobs in the last `days`: likely HR / recruiters.
// Envelopes only (no bodies), newest MAX_HR_ENVELOPES. Returns unique [{ email, name, domain }].
async function readHrSenders(imap, { days }) {
  const query = `newer_than:${days}d -from:me -from:(${PORTAL_DOMAINS.join(' OR ')}) subject:(${HIRING_WORDS})`;
  const uids = (await imap.search({ gmraw: query }, { uid: true })) || [];
  if (!uids.length) return [];
  const byEmail = new Map();
  for await (const msg of imap.fetch(uids.slice(-MAX_HR_ENVELOPES), { uid: true, envelope: true }, { uid: true })) {
    const sender = msg.envelope && msg.envelope.from && msg.envelope.from[0];
    const email = String((sender && sender.address) || '').trim().toLowerCase();
    if (!isUsableHrEmail(email) || byEmail.has(email)) continue;
    byEmail.set(email, { email, name: String(sender.name || '').slice(0, 120), domain: domainOf(email) });
  }
  return [...byEmail.values()];
}

// One Gmail session: new job alerts, replies to our applications and (when hrDays > 0) HR senders.
// The HR pass is optional and may fail on its own without losing the alerts and replies.
function scan(account, { days = 2, skipIds = new Set(), replyDays = 3, hrDays = 0 } = {}) {
  return withMailbox(account, async (imap) => ({
    alerts: await readAlerts(imap, { days, skipIds }),
    replies: await readReplies(imap, { days: replyDays }),
    hrSenders: hrDays > 0 ? await readHrSenders(imap, { days: hrDays }).catch(() => []) : [],
  }));
}

module.exports = { testAccount, scan };
