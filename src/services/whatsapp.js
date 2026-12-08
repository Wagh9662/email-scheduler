// WhatsApp sending through linked devices (scan a QR code or use a pairing code, like WhatsApp Web).
// Every user of the app links their OWN WhatsApp: one session per user id.
// This is NOT the official WhatsApp Business API: sending many messages to people
// who do not know you can get the number banned. The limits below keep the volume low.
const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');
const pino = require('pino');
const db = require('../db');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  Browsers,
} = require('@whiskeysockets/baileys');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data');
const AUTH_ROOT = path.join(DATA_DIR, 'wa-auth');

const DAILY_LIMIT = Number(process.env.WA_DAILY_LIMIT || 30);
const MIN_DELAY = Number(process.env.WA_MIN_DELAY_SEC || 20) * 1000;
const MAX_DELAY = Number(process.env.WA_MAX_DELAY_SEC || 45) * 1000;
const DEFAULT_CC = String(process.env.WA_DEFAULT_COUNTRY_CODE || '91');
const MAX_SESSIONS = Number(process.env.WA_MAX_SESSIONS || 10); // free servers have little memory

const safeId = (uid) => String(uid || '').replace(/[^\w-]/g, '').slice(0, 64) || 'admin';
const authDir = (uid) => path.join(AUTH_ROOT, safeId(uid));

// uid -> { sock, starting, state }
const sessions = new Map();
function session(uid) {
  const id = safeId(uid);
  if (!sessions.has(id)) {
    sessions.set(id, { sock: null, starting: false, state: { status: 'disconnected', qr: null, qrDataUrl: null, me: null, error: null } });
  }
  return sessions.get(id);
}

// ---------- phone numbers ----------
// Accepts "+91 98765 43210", "098765-43210", "9876543210" (adds the default country code).
function normalizePhone(raw) {
  let s = String(raw || '').trim();
  const plus = s.startsWith('+');
  s = s.replace(/[\s\-().]/g, '').replace(/^\+/, '');
  if (s.startsWith('00')) s = s.slice(2);
  if (!/^\d+$/.test(s)) return null;
  if (!plus) {
    if (s.length === 11 && s.startsWith('0')) s = DEFAULT_CC + s.slice(1);
    else if (s.length === 10) s = DEFAULT_CC + s;
  }
  if (s.length < 11 || s.length > 15) return null;
  return s;
}

// ---------- daily counter (per user, stored in MongoDB → daily_usage) ----------
const today = () => new Date().toISOString().slice(0, 10);
const usageId = (uid) => `wa:${safeId(uid)}:${today()}`;
const sentToday = (uid) => (db.get(db.C.DAILY_USAGE, usageId(uid)) || { count: 0 }).count;
async function addSent(uid) {
  const id = usageId(uid);
  const record = db.get(db.C.DAILY_USAGE, id) || { id, key: `wa:${safeId(uid)}`, date: today(), count: 0 };
  record.count++;
  await db.put(db.C.DAILY_USAGE, record);
}
const remainingToday = (uid) => Math.max(0, DAILY_LIMIT - sentToday(uid));

// ---------- connection ----------
async function start(uid) {
  const s = session(uid);
  if (s.sock || s.starting) return;
  const active = [...sessions.values()].filter((x) => x.sock).length;
  if (active >= MAX_SESSIONS) {
    s.state.error = 'Too many WhatsApp accounts are connected on this server right now. Try again later.';
    return;
  }
  s.starting = true;
  try {
    fs.mkdirSync(authDir(uid), { recursive: true });
    const { state: auth, saveCreds } = await useMultiFileAuthState(authDir(uid));
    let version;
    try { ({ version } = await fetchLatestBaileysVersion()); } catch { /* use the built-in version */ }
    s.state.status = 'connecting';
    s.state.error = null;
    const sock = makeWASocket({
      ...(version ? { version } : {}),
      auth,
      logger: pino({ level: 'silent' }),
      browser: Browsers.ubuntu('Chrome'), // a standard browser name is required for phone-number (pairing code) linking
      markOnlineOnConnect: false,
      syncFullHistory: false,
    });
    s.sock = sock;
    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', async (u) => {
      if (s.sock !== sock) return; // an old socket
      if (u.qr) {
        s.state.status = 'qr';
        s.state.qr = u.qr;
        s.state.qrDataUrl = await QRCode.toDataURL(u.qr, { margin: 1, width: 280 });
      }
      if (u.connection === 'open') {
        s.state.status = 'connected';
        s.state.qr = s.state.qrDataUrl = null;
        s.state.me = sock.user ? { id: sock.user.id.split(':')[0].split('@')[0], name: sock.user.name || '' } : null;
        console.log(`[whatsapp:${safeId(uid)}] connected`);
      }
      if (u.connection === 'close') {
        const code = u.lastDisconnect && u.lastDisconnect.error && u.lastDisconnect.error.output
          ? u.lastDisconnect.error.output.statusCode : 0;
        s.sock = null;
        s.state.qr = s.state.qrDataUrl = null;
        if (code === DisconnectReason.loggedOut) {
          fs.rmSync(authDir(uid), { recursive: true, force: true });
          s.state.status = 'disconnected';
          s.state.me = null;
          s.state.error = 'Logged out from the phone. Link WhatsApp again.';
        } else {
          s.state.status = 'connecting';
          setTimeout(() => start(uid), 3000);
        }
      }
    });
  } catch (e) {
    s.sock = null;
    s.state.status = 'disconnected';
    s.state.error = e.message;
    console.error(`[whatsapp:${safeId(uid)}]`, e.message);
  } finally {
    s.starting = false;
  }
}

async function logout(uid) {
  const s = session(uid);
  try { if (s.sock) await s.sock.logout(); } catch { /* ignore */ }
  s.sock = null;
  fs.rmSync(authDir(uid), { recursive: true, force: true });
  Object.assign(s.state, { status: 'disconnected', qr: null, qrDataUrl: null, me: null, error: null });
}

// Link without scanning: WhatsApp → Linked devices → Link a device → "Link with phone number instead".
// Needed when the app is opened on the same phone that has WhatsApp (you can't scan your own screen).
async function pairingCode(uid, rawPhone) {
  const phone = normalizePhone(rawPhone);
  if (!phone) throw new Error('Enter your WhatsApp number with country code, e.g. +91 98765 43210.');
  const s = session(uid);
  if (s.state.status === 'connected') throw new Error('WhatsApp is already connected.');
  if (!s.sock) await start(uid);
  for (let i = 0; i < 40 && s.state.status !== 'qr'; i++) {
    if (!s.sock && !s.starting) await start(uid);
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!s.sock || s.state.status !== 'qr') throw new Error(s.state.error || 'WhatsApp is not ready yet. Try again in a few seconds.');
  const code = await s.sock.requestPairingCode(phone);
  return { code: String(code).replace(/(.{4})(.{4})/, '$1-$2'), phone };
}

// Reconnect every user who linked WhatsApp before (after a server restart).
function autoStart() {
  // Older versions kept a single session directly in wa-auth/: move it to the admin's folder.
  const legacy = path.join(AUTH_ROOT, 'creds.json');
  if (fs.existsSync(legacy)) {
    const target = authDir('admin');
    fs.mkdirSync(target, { recursive: true });
    for (const f of fs.readdirSync(AUTH_ROOT)) {
      const p = path.join(AUTH_ROOT, f);
      if (fs.statSync(p).isFile()) fs.renameSync(p, path.join(target, f));
    }
  }
  if (!fs.existsSync(AUTH_ROOT)) return;
  for (const id of fs.readdirSync(AUTH_ROOT)) {
    if (fs.existsSync(path.join(AUTH_ROOT, id, 'creds.json'))) start(id);
  }
}

function getStatus(uid) {
  const s = session(uid);
  return {
    status: s.state.status,
    qr: s.state.qrDataUrl,
    me: s.state.me,
    error: s.state.error,
    sentToday: sentToday(uid),
    dailyLimit: DAILY_LIMIT,
    remainingToday: remainingToday(uid),
  };
}

// ---------- sending ----------
const isConnected = (uid) => { const s = session(uid); return s.state.status === 'connected' && !!s.sock; };
const randomDelay = () => MIN_DELAY + Math.random() * (MAX_DELAY - MIN_DELAY);

// Sends the message (+ attachments as documents) to one number from this user's WhatsApp.
// Returns { ok: true } or { ok: false, error, skip } (skip = not on WhatsApp).
async function sendTo(uid, number, text, attachments) {
  const s = session(uid);
  if (!isConnected(uid)) throw new Error('WhatsApp is not connected. Link it first.');
  const [res] = await s.sock.onWhatsApp(number);
  if (!res || !res.exists) return { ok: false, skip: true, error: 'Number is not on WhatsApp' };
  const jid = res.jid;
  if (!attachments.length) {
    await s.sock.sendMessage(jid, { text });
  } else {
    for (let i = 0; i < attachments.length; i++) {
      const a = attachments[i];
      await s.sock.sendMessage(jid, {
        document: a.content,
        mimetype: a.contentType || 'application/octet-stream',
        fileName: a.filename,
        caption: i === 0 ? text : undefined,
      });
    }
  }
  await addSent(uid);
  return { ok: true };
}

module.exports = {
  start, autoStart, logout, getStatus, isConnected, sendTo, normalizePhone, pairingCode,
  remainingToday, randomDelay, DAILY_LIMIT,
};
