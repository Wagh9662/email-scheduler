// Users, passwords, login tokens and encryption of saved SMTP passwords.
const crypto = require('crypto');
const config = require('./config');
const db = require('./db');
const { isValidEmail, hasUnsafeHeaderChars } = require('./lib/validate');

const APP_USER = process.env.APP_USER || 'admin';
const APP_PASSWORD = process.env.APP_PASSWORD || '';
// Fingerprint of APP_PASSWORD: a password the admin changed in the app is used only while APP_PASSWORD stays the same,
// so changing APP_PASSWORD on the server is how the admin password gets reset.
const ENV_PASSWORD_MARK = crypto.createHash('sha256').update(`admin-password:${APP_PASSWORD}`).digest('hex');
// Live, sign-in tokens and saved SMTP passwords depend on a real secret: the fallback below is derived from
// APP_USER / APP_PASSWORD, which are weaker and may be shared. We warn loudly (and the admin health page shows it)
// instead of refusing to start: changing the secret on a running site would log everyone out and make saved
// SMTP passwords unreadable, so a missing secret must be fixed deliberately, never by an automatic outage.
const MIN_SECRET_LENGTH = 32;
const SESSION_SECRET_OK = String(process.env.SESSION_SECRET || '').length >= MIN_SECRET_LENGTH;
if (config.IS_PROD && !SESSION_SECRET_OK) {
  console.error(`WARNING: SESSION_SECRET is missing or shorter than ${MIN_SECRET_LENGTH} characters. Set a long random value (Render → Environment) during a quiet time: it will sign everyone out and saved SMTP passwords must be entered again.`);
}
const SECRET = process.env.SESSION_SECRET || crypto.createHash('sha256').update(`es:${APP_USER}:${APP_PASSWORD}`).digest('hex');
const ADMIN_ID = 'admin';

// ---------- helpers ----------
function sameText(a, b) {
  const hashA = crypto.createHash('sha256').update(String(a)).digest();
  const hashB = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}
const sign = (text) => crypto.createHmac('sha256', SECRET).update(text).digest('base64url');
const normalizeEmail = (email) => String(email || '').trim().toLowerCase();

// ---------- password rules (same list is shown in the browser) ----------
const PASSWORD_RULES = [
  { id: 'length', label: 'Minimum 8 characters', test: (p) => p.length >= 8 },
  { id: 'upper', label: 'Uppercase', test: (p) => /[A-Z]/.test(p) },
  { id: 'lower', label: 'Lowercase', test: (p) => /[a-z]/.test(p) },
  { id: 'number', label: '1 Numeric Number', test: (p) => /\d/.test(p) },
  { id: 'special', label: '1 Special Character', test: (p) => /[^A-Za-z0-9]/.test(p) },
];
function checkPasswordStrength(password) {
  const value = String(password || '');
  if (value.length > 128) throw new Error('Password is too long (max 128 characters).');
  const missing = PASSWORD_RULES.filter((rule) => !rule.test(value)).map((rule) => rule.label);
  if (missing.length) throw new Error(`Password needs: ${missing.join(', ')}.`);
}

// ---------- password hashing (scrypt) ----------
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 64);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}
function verifyPassword(password, stored) {
  const [kind, saltB64, hashB64] = String(stored || '').split('$');
  if (kind !== 'scrypt' || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = crypto.scryptSync(String(password), Buffer.from(saltB64, 'base64'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}
const DUMMY_HASH = hashPassword(crypto.randomBytes(8).toString('hex'));

// ---------- encryption of saved SMTP passwords (AES-256-GCM) ----------
const ENCRYPTION_KEY = crypto.createHash('sha256').update(`${SECRET}:smtp-secrets`).digest();
function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', ENCRYPTION_KEY, iv);
  const data = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
  return `v1:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${data.toString('base64')}`;
}
function decrypt(blob) {
  try {
    const [version, iv, tag, data] = String(blob || '').split(':');
    if (version !== 'v1') return '';
    const decipher = crypto.createDecipheriv('aes-256-gcm', ENCRYPTION_KEY, Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

// ---------- users ----------
// The super admin signs in with APP_USER / APP_PASSWORD (or a password they changed later); everyone else registers.
function adminUser() {
  const stored = db.get(db.C.USERS, ADMIN_ID) || {};
  const nameFromMail = String(process.env.MAIL_FROM || '').replace(/\s*<.*$/, '').replace(/"/g, '').trim();
  return {
    id: ADMIN_ID, role: 'superadmin', active: true, allowDefault: true,
    name: stored.name || nameFromMail || 'Admin', email: stored.email || APP_USER,
    passHash: stored.passHash && stored.passwordSetFor === ENV_PASSWORD_MARK ? stored.passHash : null, createdAt: stored.createdAt || null, lastLoginAt: stored.lastLoginAt || null,
  };
}
const getUser = (id) => (id === ADMIN_ID ? adminUser() : db.get(db.C.USERS, id));
const findByEmail = (email) => {
  const wanted = normalizeEmail(email);
  return db.find(db.C.USERS, (user) => user.id !== ADMIN_ID && user.email === wanted)[0] || null;
};
const publicUser = (user) => user && ({
  id: user.id, name: user.name, email: user.email, role: user.role || 'user', active: user.active !== false,
  createdAt: user.createdAt || null, lastLoginAt: user.lastLoginAt || null, allowDefault: !!user.allowDefault,
  invitedBy: user.invitedBy || null,
});

// ---------- personal invite links ----------
// Every account (the admin too) has its own invite code; whoever signs up with it is recorded as invited by them.
// The admin's code lives in the admin's stored record (id 'admin').
const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I mix-ups
const newInviteCode = () => Array.from(crypto.randomBytes(10), (byte) => INVITE_ALPHABET[byte % INVITE_ALPHABET.length]).join('');
const cleanInviteCode = (code) => String(code || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 40);

async function inviteCodeFor(user) {
  const record = user.id === ADMIN_ID ? { ...(db.get(db.C.USERS, ADMIN_ID) || { id: ADMIN_ID, createdAt: new Date().toISOString() }) } : user;
  if (!record.inviteCode) {
    record.inviteCode = newInviteCode();
    await db.put(db.C.USERS, record);
  }
  return record.inviteCode;
}
// The active account that owns this personal code, or null.
function findInviter(code) {
  const wanted = cleanInviteCode(code);
  if (!wanted) return null;
  const owner = db.find(db.C.USERS, (user) => user.inviteCode === wanted)[0];
  if (!owner) return null;
  const inviter = getUser(owner.id);
  return inviter && inviter.active !== false ? inviter : null;
}
// People who signed up with this user's link (newest first).
const invitedBy = (uid) => db.find(db.C.USERS, (user) => user.invitedBy === uid)
  .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
const nameOf = (uid) => { const user = uid ? getUser(uid) : null; return user ? user.name || user.email : null; };

async function touchLogin(user) {
  const record = user.id === ADMIN_ID ? { ...(db.get(db.C.USERS, ADMIN_ID) || { id: ADMIN_ID, createdAt: new Date().toISOString() }) } : user;
  record.lastLoginAt = new Date().toISOString();
  await db.put(db.C.USERS, record);
}

// Returns the user, or throws a message that is safe to show. Same wording for every failure.
async function login(identifier, password) {
  const id = String(identifier || '').trim();
  const pass = String(password || '');
  if (sameText(id.toLowerCase(), APP_USER.toLowerCase())) {
    const admin = adminUser();
    const ok = admin.passHash ? verifyPassword(pass, admin.passHash) : (APP_PASSWORD !== '' && sameText(pass, APP_PASSWORD));
    if (!ok) throw new Error('Wrong email or password.');
    await touchLogin(admin);
    return getUser(ADMIN_ID);
  }
  const user = findByEmail(id);
  const ok = verifyPassword(pass, user ? user.passHash : DUMMY_HASH); // same work whether or not the email exists
  if (!user || !ok) throw new Error('Wrong email or password.');
  if (user.active === false) throw new Error('Your account is inactive. Please contact the admin.');
  await touchLogin(user);
  return user;
}

async function register({ name, email, password, invitedBy: inviterId = null }) {
  const cleanName = String(name || '').trim();
  const cleanEmail = normalizeEmail(email);
  if (cleanName.length < 2 || cleanName.length > 60) throw new Error('Enter your name (2–60 characters).');
  if (hasUnsafeHeaderChars(cleanName)) throw new Error('Name cannot contain < > " or line breaks.');
  if (!isValidEmail(cleanEmail)) throw new Error('Enter a valid email address.');
  if (cleanEmail === APP_USER.toLowerCase() || findByEmail(cleanEmail)) throw new Error('An account with this email already exists.');
  checkPasswordStrength(password);
  const user = {
    id: crypto.randomUUID(), name: cleanName, email: cleanEmail, passHash: hashPassword(password),
    role: 'user', active: true, allowDefault: false, createdAt: new Date().toISOString(), lastLoginAt: new Date().toISOString(),
    invitedBy: inviterId, inviteCode: newInviteCode(),
  };
  await db.put(db.C.USERS, user);
  return user;
}

// Only the signed-in user can change their own password, and they must know the current one.
async function changeOwnPassword(user, currentPassword, newPassword) {
  const current = String(currentPassword || '');
  const valid = user.id === ADMIN_ID
    ? (user.passHash ? verifyPassword(current, user.passHash) : APP_PASSWORD !== '' && sameText(current, APP_PASSWORD))
    : verifyPassword(current, user.passHash);
  if (!valid) throw new Error('Current password is wrong.');
  if (current === String(newPassword || '')) throw new Error('New password must be different from the current one.');
  checkPasswordStrength(newPassword);
  const record = user.id === ADMIN_ID ? { ...(db.get(db.C.USERS, ADMIN_ID) || { id: ADMIN_ID, createdAt: new Date().toISOString() }) } : user;
  record.passHash = hashPassword(newPassword);
  if (user.id === ADMIN_ID) record.passwordSetFor = ENV_PASSWORD_MARK;
  record.passwordChangedAt = new Date().toISOString(); // older sign-in tokens stop working
  clearResetFields(record); // a reset link asked for earlier must not undo this change
  await db.put(db.C.USERS, record);
}

// ---------- forgot password (regular users only; the admin resets by changing APP_PASSWORD) ----------
// The link carries a random token; only its sha256 is stored, so a database leak cannot be turned into a reset.
const RESET_TOKEN_MINUTES = 30;
const RESET_TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/; // 32 random bytes in base64url
const hashResetToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
function clearResetFields(record) {
  delete record.resetHash;
  delete record.resetExpiresAt;
}

// Returns { user, token } when a reset email should be sent, otherwise null. Callers must answer the same either
// way, so nobody can find out which emails have an account.
async function createPasswordReset(email) {
  const cleanEmail = normalizeEmail(email);
  if (!isValidEmail(cleanEmail) || cleanEmail === APP_USER.toLowerCase()) return null;
  const user = findByEmail(cleanEmail);
  if (!user || user.active === false) return null;
  const token = crypto.randomBytes(32).toString('base64url');
  user.resetHash = hashResetToken(token); // a newer request replaces the older link
  user.resetExpiresAt = new Date(Date.now() + RESET_TOKEN_MINUTES * 60000).toISOString();
  await db.put(db.C.USERS, user);
  return { user, token };
}

// Sets a new password from a reset link. The link works once; the new password signs out every other device.
async function resetPassword(token, newPassword) {
  const invalid = new Error('This reset link is invalid or has expired. Ask for a new one.');
  if (!RESET_TOKEN_SHAPE.test(String(token || ''))) throw invalid;
  const wanted = hashResetToken(token);
  const user = db.find(db.C.USERS, (record) => record.id !== ADMIN_ID && record.resetHash === wanted)[0];
  if (!user || user.active === false || !(Date.parse(user.resetExpiresAt || '') > Date.now())) throw invalid;
  checkPasswordStrength(newPassword); // before using up the link, so a weak password can simply be retried
  user.passHash = hashPassword(newPassword);
  user.passwordChangedAt = new Date().toISOString();
  user.lastLoginAt = user.passwordChangedAt;
  clearResetFields(user);
  await db.put(db.C.USERS, user);
  return user;
}

// Admin list: only regular users (never the admin), with search and pagination.
function listUsers({ search = '', page = 1, pageSize = 20, status = 'all' } = {}) {
  const query = String(search).trim().toLowerCase().slice(0, 100);
  const size = Math.min(Math.max(parseInt(pageSize, 10) || 20, 5), 100);
  let users = db.find(db.C.USERS, (user) => user.id !== ADMIN_ID);
  if (status === 'active') users = users.filter((user) => user.active !== false);
  if (status === 'inactive') users = users.filter((user) => user.active === false);
  if (query) users = users.filter((user) => `${user.name} ${user.email}`.toLowerCase().includes(query));
  users.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const total = users.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const current = Math.min(Math.max(parseInt(page, 10) || 1, 1), pages);
  return { total, page: current, pages, pageSize: size, items: users.slice((current - 1) * size, current * size) };
}

// ---------- tokens ----------
function makeToken(user) {
  const payload = Buffer.from(JSON.stringify({ uid: user.id, iat: Date.now(), exp: Date.now() + config.TOKEN_DAYS * 86400000 })).toString('base64url');
  return `${payload}.${sign(payload)}`;
}
// Returns the (active) user for a token, or null.
function userFromToken(token) {
  const [payload, signature] = String(token || '').split('.');
  if (!payload || !signature || !sameText(signature, sign(payload))) return null;
  let data;
  try { data = JSON.parse(Buffer.from(payload, 'base64url').toString()); } catch { return null; }
  if (!data || !(data.exp > Date.now())) return null;
  const uid = data.uid || (data.u === APP_USER ? ADMIN_ID : null); // tokens from the single-user version
  const user = uid ? getUser(uid) : null;
  if (!user || user.active === false) return null;
  const changedAt = (uid === ADMIN_ID ? (db.get(db.C.USERS, ADMIN_ID) || {}) : user).passwordChangedAt;
  const changedMs = typeof changedAt === 'number' ? changedAt : Date.parse(changedAt || '');
  if (changedMs && (data.iat || 0) < changedMs) return null; // signed out everywhere after a password change
  return user;
}

module.exports = {
  ADMIN_ID, APP_USER, PASSWORD_RULES, SESSION_SECRET_OK, sameText, encrypt, decrypt,
  getUser, publicUser, login, register, changeOwnPassword, listUsers, makeToken, userFromToken,
  inviteCodeFor, findInviter, invitedBy, nameOf, cleanInviteCode,
  RESET_TOKEN_MINUTES, createPasswordReset, resetPassword,
};
