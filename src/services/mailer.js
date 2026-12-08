// Per-user mail sending: the shared account (admin's Brevo/Gmail) or the user's own SMTP server,
// plus a daily counter per account.
const nodemailer = require('nodemailer');
const config = require('../config');
const db = require('../db');
const auth = require('../auth');
const { resolvePublicHost } = require('../lib/netguard');
const { todayKey } = require('../lib/dates');
const { isValidEmail, cleanName, hasUnsafeHeaderChars } = require('../lib/validate');

const TIMEOUTS = { connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 60000 };

// ---------- shared account ----------
function parseAddress(s) {
  const m = String(s || '').match(/^\s*"?([^"<]*?)"?\s*<\s*([^>]+)\s*>\s*$/);
  if (m) return { name: m[1].trim(), email: m[2].trim().toLowerCase() };
  return { name: '', email: String(s || '').trim().toLowerCase() };
}
const SHARED_FROM = parseAddress(config.MAIL_FROM);
const SHARED_SENDERS = [SHARED_FROM.email, ...config.MAIL_SENDERS].filter((e, i, a) => e && a.indexOf(e) === i);
const sharedTransport = nodemailer.createTransport({ ...config.SMTP, auth: { user: config.SMTP.user, pass: config.SMTP.pass }, ...TIMEOUTS });

// Mail from the app itself (password reset links). Always goes through the shared account, whatever the
// user's own settings are, because the user may be locked out of the account they would configure.
// It is not counted in the shared daily quota: it is rare, rate-limited, and must work when the quota is used up.
function sendSystemMail({ to, subject, text, html }) {
  const from = SHARED_FROM.name ? { name: SHARED_FROM.name, address: SHARED_FROM.email } : SHARED_FROM.email;
  return sharedTransport.sendMail({ from, to, subject, text, html });
}

// ---------- settings ----------
function settingsOf(uid) {
  const s = db.get(db.C.USER_SETTINGS, uid);
  if (s) return s;
  return { id: uid, mode: uid === auth.ADMIN_ID ? 'default' : 'custom', smtp: {}, dailyLimit: 500 };
}
const canUseShared = (user) => !!user && (user.role === 'superadmin' || !!user.allowDefault);
const customReady = (s) => !!(s.smtp && s.smtp.host && s.smtp.port && s.smtp.user && s.smtp.passEnc && s.smtp.fromEmail);

// Settings as the browser may see them (never the password).
function publicSettings(user) {
  const s = settingsOf(user.id);
  const smtp = s.smtp || {};
  return {
    mode: s.mode === 'default' && canUseShared(user) ? 'default' : 'custom',
    canUseDefault: canUseShared(user),
    defaultFrom: canUseShared(user) ? SHARED_FROM.email : null,
    smtp: {
      host: smtp.host || '', port: smtp.port || 587, secure: smtp.secure || 'auto', user: smtp.user || '',
      fromEmail: smtp.fromEmail || '', fromName: smtp.fromName || '', hasPassword: !!smtp.passEnc,
    },
    dailyLimit: s.dailyLimit || 500,
    configured: s.mode === 'default' ? canUseShared(user) : customReady(s),
    updatedAt: s.updatedAt || null,
  };
}

// Validates a settings form. Returns the cleaned SMTP block (password still plain) or throws.
function cleanSmtpInput(input, previous) {
  const i = input && typeof input === 'object' ? input : {};
  const host = String(i.host || '').trim().toLowerCase().slice(0, 253);
  const port = Number(i.port);
  const user = String(i.user || '').trim().slice(0, 254);
  const fromEmail = String(i.fromEmail || '').trim().toLowerCase();
  const fromName = cleanName(i.fromName, 70);
  const secure = ['auto', 'ssl', 'starttls'].includes(i.secure) ? i.secure : 'auto';
  let pass = typeof i.pass === 'string' ? i.pass : '';
  if (!host) throw new Error('SMTP host is required.');
  if (!config.SMTP_ALLOWED_PORTS.includes(port)) throw new Error(`Port must be one of ${config.SMTP_ALLOWED_PORTS.join(', ')}.`);
  if (!user) throw new Error('SMTP username is required.');
  if (!isValidEmail(fromEmail)) throw new Error('Enter a valid office e-mail (the address emails are sent from).');
  if (fromName && hasUnsafeHeaderChars(fromName)) throw new Error('Sender name cannot contain < > " or line breaks.');
  if (pass.length > 500) throw new Error('Password is too long.');
  const keepOld = !pass && previous && previous.passEnc && previous.host === host && previous.user === user;
  if (!pass && !keepOld) throw new Error('SMTP password is required.');
  if (!pass) pass = auth.decrypt(previous.passEnc);
  return { host, port, user, pass, fromEmail, fromName, secure };
}

async function buildCustomTransport(smtp, pass) {
  const ip = config.ALLOW_PRIVATE_SMTP_FOR_TESTS ? smtp.host : await resolvePublicHost(smtp.host); // SSRF guard, pins the checked address
  const secure = smtp.secure === 'ssl' || (smtp.secure !== 'starttls' && Number(smtp.port) === 465);
  return nodemailer.createTransport({
    host: ip, port: Number(smtp.port), secure,
    requireTLS: !secure && Number(smtp.port) !== 25 && !config.ALLOW_PRIVATE_SMTP_FOR_TESTS, // never send the password unencrypted
    auth: { user: smtp.user, pass },
    tls: { servername: smtp.host, minVersion: 'TLSv1.2' },
    ...TIMEOUTS,
  });
}

// Tests settings without saving them. Optionally sends a short test email to `sendTo`.
// Turns low-level SMTP/network errors into a plain sentence and the form field it is about.
function explainSmtpError(error, smtp = {}) {
  const code = String((error && (error.code || error.responseCode)) || '');
  const port = Number(smtp.port);
  if (config.SMTP_BLOCKED_PORTS.includes(port) && ['ETIMEDOUT', 'ECONNECTION', 'ESOCKET', 'ECONNREFUSED'].includes(code)) {
    return { field: 'port', message: `This server cannot use port ${port}: the hosting provider blocks it. Use a provider that offers port 2525 (Brevo, SendGrid, Mailgun, SMTP2GO).` };
  }
  const known = {
    EDNS: ['host', 'Host not found. Check the SMTP host name.'],
    ENOTFOUND: ['host', 'Host not found. Check the SMTP host name.'],
    EAI_AGAIN: ['host', 'Host not found. Check the SMTP host name.'],
    ECONNREFUSED: ['port', 'The mail server refused the connection. Check the port.'],
    ETIMEDOUT: ['port', 'The mail server did not answer. Check the host and port.'],
    ECONNECTION: ['port', 'Could not open a connection. Check the host, port and security.'],
    ESOCKET: ['port', 'Could not open a secure connection. Try another port or security option.'],
    EAUTH: ['pass', 'Login failed. Check the username and password (Gmail needs an App Password).'],
    535: ['pass', 'Login failed. Check the username and password (Gmail needs an App Password).'],
  };
  if (known[code]) return { field: known[code][0], message: known[code][1] };
  if (!code) return { field: error.field || null, message: error.message }; // our own validation message
  return { field: null, message: `Could not connect: ${error.message}` };
}

async function testSmtp(smtp, sendTo) {
  const t = await buildCustomTransport(smtp, smtp.pass);
  try {
    await t.verify();
    if (sendTo) {
      await t.sendMail({
        from: smtp.fromName ? { name: smtp.fromName, address: smtp.fromEmail } : smtp.fromEmail,
        to: sendTo, subject: 'Email Scheduler – test email',
        text: 'Your SMTP settings work. You can now schedule emails from Email Scheduler.',
      });
    }
  } finally {
    t.close();
  }
}

// Cached transports for custom accounts (rebuilt when settings change).
const customCache = new Map(); // uid -> { stamp, transport }
async function customTransport(uid, s) {
  const stamp = s.updatedAt || '';
  const hit = customCache.get(uid);
  if (hit && hit.stamp === stamp) return hit.transport;
  if (hit) hit.transport.close();
  const t = await buildCustomTransport(s.smtp, auth.decrypt(s.smtp.passEnc));
  customCache.set(uid, { stamp, transport: t });
  return t;
}
function forgetTransport(uid) {
  const hit = customCache.get(uid);
  if (hit) hit.transport.close();
  customCache.delete(uid);
}

// ---------- daily counters ----------
const statId = (key) => `${key}:${todayKey()}`;
const usedToday = (key) => (db.get(db.C.DAILY_USAGE, statId(key)) || { count: 0 }).count;
async function addUsed(key, n) {
  const id = statId(key);
  const cur = db.get(db.C.DAILY_USAGE, id) || { id, key, date: todayKey(), count: 0 };
  cur.count += n;
  await db.put(db.C.DAILY_USAGE, cur);
}

// Everything needed to send for this user. Throws a readable message if they can't send yet.
async function contextFor(user) {
  if (!user || user.active === false) throw new Error('This account is inactive.');
  const s = settingsOf(user.id);
  if (s.mode === 'default') {
    if (!canUseShared(user)) throw new Error('Set up your email first: Settings → Email configuration.');
    return {
      kind: 'shared', transport: sharedTransport, quotaKey: 'shared', limit: config.SHARED_DAILY_LIMIT,
      from(job) {
        const email = job.fromEmail && SHARED_SENDERS.includes(job.fromEmail) ? job.fromEmail : SHARED_FROM.email;
        const name = job.fromName !== undefined ? job.fromName : SHARED_FROM.name;
        return name ? { name, address: email } : email;
      },
    };
  }
  if (!customReady(s)) throw new Error('Set up your email first: Settings → Email configuration.');
  const transport = await customTransport(user.id, s);
  return {
    kind: 'custom', transport, quotaKey: `u:${user.id}`, limit: Math.min(s.dailyLimit || 500, config.CUSTOM_DAILY_LIMIT_MAX),
    from(job) {
      const name = job.fromName !== undefined && job.fromName !== '' ? job.fromName : (s.smtp.fromName || user.name || '');
      return name ? { name, address: s.smtp.fromEmail } : s.smtp.fromEmail;
    },
  };
}
const remaining = (ctx) => Math.max(0, ctx.limit - usedToday(ctx.quotaKey));

// What the compose form may offer as "From".
function sendersFor(user) {
  const s = settingsOf(user.id);
  if (s.mode === 'default' && canUseShared(user)) return { senders: SHARED_SENDERS, defaultName: SHARED_FROM.name };
  return { senders: s.smtp && s.smtp.fromEmail ? [s.smtp.fromEmail] : [], defaultName: (s.smtp && s.smtp.fromName) || user.name || '' };
}

async function usageFor(user) {
  const s = settingsOf(user.id);
  const shared = s.mode === 'default' && canUseShared(user);
  const key = shared ? 'shared' : `u:${user.id}`;
  const limit = shared ? config.SHARED_DAILY_LIMIT : Math.min(s.dailyLimit || 500, config.CUSTOM_DAILY_LIMIT_MAX);
  const used = usedToday(key);
  return { sentToday: used, dailyLimit: limit, remaining: Math.max(0, limit - used), date: todayKey(), timezone: config.APP_TZ, shared };
}

// For the admin list: email set-up and today's count for many users at once (one pass, no per-user lookups).
function summariesFor(users) {
  const settingsById = new Map(db.all(db.C.USER_SETTINGS).map((record) => [record.id, record]));
  const today = todayKey();
  const usedByKey = new Map(db.find(db.C.DAILY_USAGE, (record) => record.date === today).map((record) => [record.key, record.count]));
  return new Map(users.map((user) => {
    const record = settingsById.get(user.id) || { mode: 'custom', smtp: {} };
    const shared = record.mode === 'default' && canUseShared(user);
    return [user.id, {
      emailConfigured: shared || customReady(record),
      sentToday: shared ? 0 : usedByKey.get(`u:${user.id}`) || 0,
    }];
  }));
}

async function verifyFor(user) {
  const ctx = await contextFor(user);
  await ctx.transport.verify();
  const from = ctx.from({});
  return typeof from === 'string' ? from : `${from.name} <${from.address}>`;
}

module.exports = {
  settingsOf, publicSettings, cleanSmtpInput, testSmtp, explainSmtpError, forgetTransport, canUseShared,
  contextFor, remaining, addUsed, usageFor, sendersFor, verifyFor, summariesFor, SHARED_SENDERS, sendSystemMail,
};
