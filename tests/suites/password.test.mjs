// Forgot password over HTTP, plus the link-expiry rule checked directly against the test database.
// Reset links are read from the fake SMTP server's HTTP view (tests/helpers/fake-smtp.js).
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const B = process.env.BASE_URL || 'http://127.0.0.1:3999';
const MAIL_API = process.env.FAKE_SMTP_API || `http://127.0.0.1:${Number(process.env.SMTP_PORT || 2525) + 1}`;
const ADMIN_USER = process.env.TEST_ADMIN_USER;
const ADMIN_PASSWORD = process.env.TEST_ADMIN_PASSWORD;
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  -> ' + extra : ''}`); };
async function call(path, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(B + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null; try { data = await r.json(); } catch {}
  return { status: r.status, data };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STRONG = 'Str0ng@Pass';
const NEW_PASSWORD = 'N3w@Passw0rd';
const forgot = (email) => call('/api/password/forgot', { method: 'POST', body: { email } });
const reset = (token, newPassword) => call('/api/password/reset', { method: 'POST', body: { token, newPassword } });
const login = (username, password) => call('/api/login', { method: 'POST', body: { username, password } });

async function mailsTo(address) {
  try {
    const r = await fetch(`${MAIL_API}/messages?to=${encodeURIComponent(address)}`);
    return r.ok ? await r.json() : null;
  } catch { return null; }
}
// The link is in the message body; quoted-printable may wrap it (=\r\n) and encode '=' as =3D.
const linkToken = (text) => {
  const plain = text.replace(/=\r?\n/g, '').replace(/=3D/gi, '=');
  const match = plain.match(/\?reset=([A-Za-z0-9_-]{43})/);
  return match ? match[1] : null;
};
// Only messages received after `since` count: a shared fake SMTP (npm run dev) keeps mails of earlier runs.
async function waitForResetToken(address, since = '') {
  for (let i = 0; i < 20; i += 1) {
    const mails = (await mailsTo(address) || []).filter((mail) => mail.receivedAt >= since);
    if (mails.length > 0) return { token: linkToken(mails[0].text), text: mails[0].text };
    await sleep(150);
  }
  return null;
}

// ---------- setup ----------
const suiteStart = new Date(Date.now() - 1000).toISOString();
const adm = (await login(ADMIN_USER, ADMIN_PASSWORD)).data.token;
const alice = await call('/api/register', { method: 'POST', body: { name: 'Alice & Co', email: 'reset.alice@x.com', password: STRONG, invite: 'JOIN2026' } });
const carl = await call('/api/register', { method: 'POST', body: { name: 'Carl', email: 'reset.carl@x.com', password: STRONG, invite: 'JOIN2026' } });
await call(`/api/admin/users/${carl.data.user.id}`, { method: 'PATCH', token: adm, body: { active: false } });
const mailApiUp = (await mailsTo('nobody@x.com')) !== null;
if (!mailApiUp) console.log(`NOTE  fake SMTP message view not reachable at ${MAIL_API} (an older fake SMTP may hold port 2525); link tests are skipped`);

// ---------- asking for a link (5 per hour per network: 4 used here, the rate-limit test uses the rest) ----------
const unknown = await forgot('nobody.here@x.com');
ok('unknown email: generic answer', unknown.status === 200 && /If an account exists/.test(unknown.data.message), unknown.data && unknown.data.message);
const known = await forgot('Reset.Alice@X.com ');
ok('known email: exactly the same answer', known.status === 200 && JSON.stringify(known.data) === JSON.stringify(unknown.data));
const admin = await forgot(ADMIN_USER);
ok('admin: same answer (admin resets via APP_PASSWORD)', admin.status === 200 && JSON.stringify(admin.data) === JSON.stringify(unknown.data));
const inactive = await forgot('reset.carl@x.com');
ok('inactive user: same answer', inactive.status === 200 && JSON.stringify(inactive.data) === JSON.stringify(unknown.data));

if (mailApiUp) {
  const mail = await waitForResetToken('reset.alice@x.com', suiteStart);
  ok('reset email sent with a link', !!(mail && mail.token));
  ok('user name is escaped in the HTML email', !!mail && mail.text.includes('Hi Alice &amp; Co,'));
  await sleep(300);
  ok('no email for the admin', (await mailsTo(ADMIN_USER)).length === 0);
  ok('no email for an inactive user', (await mailsTo('reset.carl@x.com')).length === 0);

  const token = mail && mail.token;
  const weak = await reset(token, 'weakpass');
  ok('weak new password rejected', weak.status === 400 && /Password needs/.test(weak.data.error), weak.data && weak.data.error);
  const done = await reset(token, NEW_PASSWORD);
  ok('reset works and signs in', done.status === 200 && !!done.data.token && done.data.user.email === 'reset.alice@x.com', done.data && done.data.error);
  ok('reset response has no reset fields', !/resetHash|resetExpiresAt/.test(JSON.stringify(done.data)));
  ok('new login token works', (await call('/api/me', { token: done.data.token })).status === 200);
  ok('old login token revoked after reset', (await call('/api/me', { token: alice.data.token })).status === 401);
  ok('old password no longer works', (await login('reset.alice@x.com', STRONG)).status === 401);
  ok('new password works', (await login('reset.alice@x.com', NEW_PASSWORD)).status === 200);
  const again = await reset(token, 'An0ther@Pass');
  ok('link works only once', again.status === 400 && /invalid or has expired/.test(again.data.error));
} else {
  console.log('SKIP  reset link tests (no message view)');
}
ok('made-up token rejected', (await reset('A'.repeat(43), NEW_PASSWORD)).status === 400);
ok('malformed token rejected', (await reset({ $ne: '' }, NEW_PASSWORD)).status === 400);

// ---------- rate limit: 5 per hour per network ----------
let blocked = 0;
for (let i = 0; i < 3; i += 1) if ((await forgot(`spam${i}@x.com`)).status === 429) blocked += 1;
ok('forgot-password rate limit (5 per hour per network)', blocked === 2, `${blocked} blocked`);

// ---------- expired link (checked in-process: waiting 30 minutes over HTTP is not practical) ----------
const db = require('../../src/db');
const auth = require('../../src/auth');
await db.init();
const pending = await auth.createPasswordReset('reset.alice@x.com');
ok('in-process: a link is created for an active user', !!(pending && pending.token));
const stored = db.get(db.C.USERS, pending.user.id);
ok('only the hash of the link is stored', stored.resetHash && stored.resetHash !== pending.token && !JSON.stringify(stored).includes(pending.token));
stored.resetExpiresAt = new Date(Date.now() - 1000).toISOString();
await db.put(db.C.USERS, stored);
let expiredError = '';
try { await auth.resetPassword(pending.token, 'Exp1red@Pass'); } catch (error) { expiredError = error.message; }
ok('expired link rejected', /invalid or has expired/.test(expiredError), expiredError);
ok('in-process: admin never gets a link', (await auth.createPasswordReset(ADMIN_USER)) === null);

// ---------- the answer never waits for the link to be saved or mailed (timing must not reveal accounts) ----------
{
  const express = require('express');
  const passwordRoutes = require('../../src/routes/password.routes');
  const realCreate = auth.createPasswordReset;
  let created = 0;
  auth.createPasswordReset = () => new Promise((resolve) => setTimeout(() => { created += 1; resolve(null); }, 800));
  const app = express();
  app.use(express.json());
  app.use('/api', passwordRoutes);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const started = Date.now();
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/password/forgot`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'slow.db@x.com' }) });
  const took = Date.now() - started;
  ok('forgot answers before the (slow) reset link is saved and mailed', response.status === 200 && took < 500 && created === 0, `${took} ms`);
  await sleep(900);
  ok('the reset link is still created in the background', created === 1);
  auth.createPasswordReset = realCreate;
  server.close();
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
