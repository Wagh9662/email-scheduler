// WhatsApp sending through a linked device (scan a QR code, like WhatsApp Web).
// This is NOT the official WhatsApp Business API: sending many messages to people
// who do not know you can get the number banned. Limits below keep the volume low.
const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');
const pino = require('pino');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  Browsers,
} = require('@whiskeysockets/baileys');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const AUTH_DIR = path.join(DATA_DIR, 'wa-auth');
const STATS_FILE = path.join(DATA_DIR, 'wa-stats.json');

const DAILY_LIMIT = Number(process.env.WA_DAILY_LIMIT || 30);
const MIN_DELAY = Number(process.env.WA_MIN_DELAY_SEC || 20) * 1000;
const MAX_DELAY = Number(process.env.WA_MAX_DELAY_SEC || 45) * 1000;
const DEFAULT_CC = String(process.env.WA_DEFAULT_COUNTRY_CODE || '91');

const state = { status: 'disconnected', qr: null, qrDataUrl: null, me: null, error: null };
let sock = null;
let starting = false;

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

// ---------- daily counter ----------
const today = () => new Date().toISOString().slice(0, 10);
function readStats() {
  try {
    const s = JSON.parse(fs.readFileSync(STATS_FILE, 'utf8'));
    return s.date === today() ? s : { date: today(), count: 0 };
  } catch {
    return { date: today(), count: 0 };
  }
}
function addSent() {
  const s = readStats();
  s.count++;
  fs.writeFileSync(STATS_FILE, JSON.stringify(s));
}
const sentToday = () => readStats().count;
const remainingToday = () => Math.max(0, DAILY_LIMIT - sentToday());

// ---------- connection ----------
async function start() {
  if (sock || starting) return;
  starting = true;
  try {
    fs.mkdirSync(AUTH_DIR, { recursive: true });
    const { state: auth, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    let version;
    try { ({ version } = await fetchLatestBaileysVersion()); } catch { /* use the built-in version */ }
    state.status = 'connecting';
    state.error = null;
    sock = makeWASocket({
      ...(version ? { version } : {}),
      auth,
      logger: pino({ level: 'silent' }),
      browser: Browsers.ubuntu('Chrome'), // a standard browser name is required for phone-number (pairing code) linking
      markOnlineOnConnect: false,
      syncFullHistory: false,
    });
    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', async (u) => {
      if (u.qr) {
        state.status = 'qr';
        state.qr = u.qr;
        state.qrDataUrl = await QRCode.toDataURL(u.qr, { margin: 1, width: 280 });
      }
      if (u.connection === 'open') {
        state.status = 'connected';
        state.qr = state.qrDataUrl = null;
        state.me = sock.user ? { id: sock.user.id.split(':')[0].split('@')[0], name: sock.user.name || '' } : null;
        console.log('[whatsapp] connected as', state.me && state.me.id);
      }
      if (u.connection === 'close') {
        const code = u.lastDisconnect && u.lastDisconnect.error && u.lastDisconnect.error.output
          ? u.lastDisconnect.error.output.statusCode : 0;
        sock = null;
        state.qr = state.qrDataUrl = null;
        if (code === DisconnectReason.loggedOut) {
          fs.rmSync(AUTH_DIR, { recursive: true, force: true });
          state.status = 'disconnected';
          state.me = null;
          state.error = 'Logged out from the phone. Scan the QR code again.';
          console.log('[whatsapp] logged out');
        } else {
          state.status = 'connecting';
          console.log('[whatsapp] connection closed (code ' + code + '), reconnecting…');
          setTimeout(start, 3000);
        }
      }
    });
  } catch (e) {
    sock = null;
    state.status = 'disconnected';
    state.error = e.message;
    console.error('[whatsapp]', e.message);
  } finally {
    starting = false;
  }
}

// Link without scanning: WhatsApp → Linked devices → Link a device → "Link with phone number instead".
// Needed when the app is opened on the same phone that has WhatsApp (you can't scan your own screen).
async function pairingCode(rawPhone) {
  const phone = normalizePhone(rawPhone);
  if (!phone) throw new Error('Enter your WhatsApp number with country code, e.g. +91 98765 43210.');
  if (state.status === 'connected') throw new Error('WhatsApp is already connected.');
  if (!sock) await start();
  // Wait until the socket is ready to link (it shows a QR first).
  for (let i = 0; i < 40 && state.status !== 'qr'; i++) {
    if (!sock && !starting) await start();
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!sock || state.status !== 'qr') throw new Error('WhatsApp is not ready yet. Try again in a few seconds.');
  const code = await sock.requestPairingCode(phone);
  state.pairing = { phone, code, at: Date.now() };
  return { code: String(code).replace(/(.{4})(.{4})/, '$1-$2'), phone };
}

async function logout() {
  try { if (sock) await sock.logout(); } catch { /* ignore */ }
  sock = null;
  fs.rmSync(AUTH_DIR, { recursive: true, force: true });
  Object.assign(state, { status: 'disconnected', qr: null, qrDataUrl: null, me: null, error: null });
}

// Connect automatically on startup if this device was linked before.
function autoStart() {
  if (fs.existsSync(path.join(AUTH_DIR, 'creds.json'))) start();
}

function getStatus() {
  return {
    status: state.status,
    qr: state.qrDataUrl,
    me: state.me,
    error: state.error,
    sentToday: sentToday(),
    dailyLimit: DAILY_LIMIT,
    remainingToday: remainingToday(),
  };
}

// ---------- sending ----------
const isConnected = () => state.status === 'connected' && sock;
const randomDelay = () => MIN_DELAY + Math.random() * (MAX_DELAY - MIN_DELAY);

// Sends the message (+ attachments as documents) to one number.
// Returns { ok: true } or { ok: false, error, skip } (skip = not on WhatsApp).
async function sendTo(number, text, attachments) {
  if (!isConnected()) throw new Error('WhatsApp is not connected. Scan the QR code.');
  const [res] = await sock.onWhatsApp(number);
  if (!res || !res.exists) return { ok: false, skip: true, error: 'Number is not on WhatsApp' };
  const jid = res.jid;
  if (!attachments.length) {
    await sock.sendMessage(jid, { text });
  } else {
    for (let i = 0; i < attachments.length; i++) {
      const a = attachments[i];
      await sock.sendMessage(jid, {
        document: a.content,
        mimetype: a.contentType || 'application/octet-stream',
        fileName: a.filename,
        caption: i === 0 ? text : undefined,
      });
    }
  }
  addSent();
  return { ok: true };
}

module.exports = {
  start, autoStart, logout, getStatus, isConnected, sendTo, normalizePhone, pairingCode,
  remainingToday, randomDelay, DAILY_LIMIT,
};
