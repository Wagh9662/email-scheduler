const B = process.env.BASE_URL || 'http://127.0.0.1:3999';
const ADMIN_USER = process.env.TEST_ADMIN_USER;
const ADMIN_PASSWORD = process.env.TEST_ADMIN_PASSWORD;
const ADMIN_NAME = process.env.TEST_ADMIN_NAME;
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  -> ' + extra : ''}`); };
async function call(path, { method = 'GET', token, body, form, headers = {} } = {}) {
  const h = { ...headers };
  if (token) h.Authorization = 'Bearer ' + token;
  let payload;
  if (form) payload = form; else if (body !== undefined) { h['Content-Type'] = 'application/json'; payload = typeof body === 'string' ? body : JSON.stringify(body); }
  const r = await fetch(B + path, { method, headers: h, body: payload });
  let data = null; try { data = await r.json(); } catch {}
  return { status: r.status, data, headers: r.headers };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STRONG = 'Str0ng@Pass';

// ---------- config + registration ----------
const cfg = await call('/api/config');
ok('config exposes registrationOpen + 5 password rules', cfg.data.registrationOpen === true && cfg.data.passwordRules.length === 5);
ok('register: wrong invite rejected', (await call('/api/register', { method: 'POST', body: { name: 'A', email: 'a@x.com', password: STRONG, invite: 'nope' } })).status === 403);
const weak = await call('/api/register', { method: 'POST', body: { name: 'Alice', email: 'alice@x.com', password: 'weakpass', invite: 'JOIN2026' } });
ok('register: weak password rejected', weak.status === 400, weak.data.error);
const ra = await call('/api/register', { method: 'POST', body: { name: 'Alice', email: 'Alice@X.com', password: STRONG, invite: 'JOIN2026' } });
ok('register Alice', ra.status === 201 && ra.data.token, ra.data.user && ra.data.user.email);
const rb = await call('/api/register', { method: 'POST', body: { name: 'Bob', email: 'bob@x.com', password: STRONG, invite: 'JOIN2026' } });
ok('register Bob', rb.status === 201);
ok('register: duplicate email rejected', (await call('/api/register', { method: 'POST', body: { name: 'A2', email: 'alice@x.com', password: STRONG, invite: 'JOIN2026' } })).status === 400);
let regBlocked = 0; for (let i = 0; i < 6; i++) if ((await call('/api/register', { method: 'POST', body: { name: 'User ' + i, email: `u${i}@x.com`, password: STRONG, invite: 'JOIN2026' } })).status === 429) regBlocked++;
ok('register rate limit (5 per hour per network)', regBlocked > 0, regBlocked + ' blocked');
let A = ra.data.token, Bt = rb.data.token;

// ---------- login ----------
ok('login wrong password', (await call('/api/login', { method: 'POST', body: { username: 'alice@x.com', password: 'Wrong@123' } })).status === 401);
ok('login unknown email same message', (await call('/api/login', { method: 'POST', body: { username: 'nobody@x.com', password: 'Wrong@123' } })).data.error === 'Wrong email or password.');
ok('login NoSQL-style object rejected', (await call('/api/login', { method: 'POST', body: { username: { $ne: '' }, password: { $ne: '' } } })).status === 401);
const adm = await call('/api/login', { method: 'POST', body: { username: ADMIN_USER, password: ADMIN_PASSWORD } });
ok('admin login', adm.status === 200 && adm.data.user.role === 'superadmin');
const ADM = adm.data.token;
ok('no token -> 401', (await call('/api/emails')).status === 401);
ok('forged token -> 401', (await call('/api/emails', { token: A.split('.')[0] + '.AAAA' })).status === 401);
const me = await call('/api/me', { token: A });
ok('/me for new user: email not configured, no senders', me.data.emailConfigured === false && me.data.senders.length === 0);

// ---------- settings ----------
ok('non-admin cannot pick shared/default email', (await call('/api/settings', { method: 'PUT', token: A, body: { mode: 'default' } })).status === 403);
ok('settings: bad port rejected', (await call('/api/settings', { method: 'PUT', token: A, body: { mode: 'custom', smtp: { host: '127.0.0.1', port: 8080, user: 'x', pass: 'y', fromEmail: 'alice@x.com' } } })).status === 400);
const save = await call('/api/settings', { method: 'PUT', token: A, body: { mode: 'custom', smtp: { host: '127.0.0.1', port: 2525, secure: 'starttls', user: 'alice', pass: 'secret', fromEmail: 'alice@x.com', fromName: 'Alice' }, dailyLimit: 50 } });
ok('settings saved', save.status === 200 && save.data.configured === true, JSON.stringify(save.data.smtp));
ok('settings never return the password', !JSON.stringify(save.data).includes('secret') && save.data.smtp.hasPassword === true);
ok('settings: keep saved password when empty', (await call('/api/settings', { method: 'PUT', token: A, body: { mode: 'custom', smtp: { host: '127.0.0.1', port: 2525, secure: 'starttls', user: 'alice', pass: '', fromEmail: 'alice@x.com', fromName: 'Alice W' }, dailyLimit: 50 } })).status === 200);
await call('/api/settings', { method: 'PUT', token: Bt, body: { mode: 'custom', smtp: { host: '127.0.0.1', port: 2525, secure: 'starttls', user: 'bob', pass: 'pw', fromEmail: 'bob@x.com', fromName: 'Bob' } } });

// ---------- sending (Alice bulk 20, Bob single at the same time) ----------
const fA = new FormData();
fA.set('to', Array.from({ length: 20 }, (_, i) => `hr${i}@co.com`).join(','));
fA.set('subject', 'Alice bulk'); fA.set('body', 'hi'); fA.set('separate', 'true'); fA.set('sendNow', 'true');
fA.append('attachments', new Blob(['%PDF-1.4 resume']), 'Alice_Resume.pdf');
const jA = await call('/api/emails', { method: 'POST', token: A, form: fA });
ok('Alice bulk scheduled with attachment', jA.status === 201 && jA.data.attachments[0].name === 'Alice_Resume.pdf');
await sleep(1500);
const fB = new FormData(); fB.set('to', 'hr@bobco.com'); fB.set('subject', 'Bob single'); fB.set('body', 'hello'); fB.set('sendNow', 'true');
const jB = await call('/api/emails', { method: 'POST', token: Bt, form: fB });
ok('Bob single scheduled', jB.status === 201);
await sleep(4000);
const bobJob = (await call('/api/emails', { token: Bt })).data.find((j) => j.id === jB.data.id);
const aliceJob = (await call('/api/emails', { token: A })).data.find((j) => j.id === jA.data.id);
ok("Bob's mail went while Alice's bulk was still running (parallel users)", bobJob.status === 'sent' && aliceJob.status === 'sending', `bob=${bobJob.status} alice=${aliceJob.status} ${aliceJob.done}/20`);

// ---------- isolation (IDOR) ----------
ok("Bob does not see Alice's jobs", !(await call('/api/emails', { token: Bt })).data.some((j) => j.id === jA.data.id));
ok("Bob cannot cancel Alice's job", (await call('/api/emails/' + jA.data.id, { method: 'DELETE', token: Bt })).status === 404);
ok('path-trick id rejected', (await call('/api/emails/..%2F..%2Fadmin', { method: 'DELETE', token: Bt })).status === 404);
await call('/api/templates', { method: 'PUT', token: A, body: { templates: [{ name: 'Pune HR', to: ['p1@co.com'], job: { name: 'Alice', role: 'QA' } }] } });
const aT = (await call('/api/templates', { token: A })).data;
ok('Alice template saved with job details', aT.length === 1 && aT[0].job && aT[0].job.role === 'QA');
ok("Bob does not see Alice's templates", (await call('/api/templates', { token: Bt })).data.length === 0);
const steal = await call('/api/templates', { method: 'PUT', token: Bt, body: { templates: [{ id: aT[0].id, name: 'mine', to: ['x@x.com'] }] } });
ok("Bob reusing Alice's template id gets a new id (no overwrite)", steal.data[0].id !== aT[0].id && (await call('/api/templates', { token: A })).data[0].name === 'Pune HR');

// ---------- admin ----------
ok('user cannot open admin API', (await call('/api/admin/users', { token: A })).status === 403);
const p1 = await call('/api/admin/users?page=1&pageSize=5', { token: ADM });
ok('admin list: only regular users, admin not included', p1.data.total === 2 && !p1.data.items.some((u) => u.id === 'admin'), `total=${p1.data.total}`);
const s1 = await call('/api/admin/users?search=alice', { token: ADM });
ok('admin search', s1.data.total === 1 && s1.data.items[0].email === 'alice@x.com' && s1.data.items[0].emailConfigured === true);
const bobId = rb.data.user.id;
ok('admin deactivates Bob', (await call('/api/admin/users/' + bobId, { method: 'PATCH', token: ADM, body: { active: false } })).data.active === false);
ok("Bob's token stops working", (await call('/api/emails', { token: Bt })).status === 401);
ok('Bob cannot log in while inactive', (await call('/api/login', { method: 'POST', body: { username: 'bob@x.com', password: STRONG } })).data.error.includes('inactive'));
ok('inactive filter', (await call('/api/admin/users?status=inactive', { token: ADM })).data.total === 1);
await call('/api/admin/users/' + bobId, { method: 'PATCH', token: ADM, body: { active: true } });
Bt = (await call('/api/login', { method: 'POST', body: { username: 'bob@x.com', password: STRONG } })).data.token;
ok('Bob reactivated and logs in', !!Bt);
ok('admin cannot manage the admin account', (await call('/api/admin/users/admin', { method: 'PATCH', token: ADM, body: { active: false } })).status === 404);

// ---------- password change ----------
ok('password: wrong current rejected', (await call('/api/account/password', { method: 'POST', token: Bt, body: { currentPassword: 'Nope@123', newPassword: 'N3w@Passw0rd' } })).status === 400);
ok('password: weak new rejected', (await call('/api/account/password', { method: 'POST', token: Bt, body: { currentPassword: STRONG, newPassword: 'short' } })).status === 400);
const ch = await call('/api/account/password', { method: 'POST', token: Bt, body: { currentPassword: STRONG, newPassword: 'N3w@Passw0rd' } });
ok('password changed, new token given', ch.status === 200 && ch.data.token);
await sleep(5);
ok('old token signed out', (await call('/api/emails', { token: Bt })).status === 401);
ok('new token works', (await call('/api/emails', { token: ch.data.token })).status === 200);
ok('login with new password', (await call('/api/login', { method: 'POST', body: { username: 'bob@x.com', password: 'N3w@Passw0rd' } })).status === 200);

// ---------- abuse ----------
ok('CORS: unknown site blocked', (await call('/api/config', { headers: { Origin: 'https://evil.example' } })).status === 403);
ok('big JSON body rejected', (await call('/api/login', { method: 'POST', body: JSON.stringify({ username: 'x'.repeat(1200000) }) })).status === 413);
ok('broken JSON -> 400 without details', (await call('/api/login', { method: 'POST', body: '{bad json' })).data.error === 'Invalid request.');
const head = await call('/api/config');
ok('security headers present', head.headers.get('x-content-type-options') === 'nosniff' && head.headers.get('x-frame-options') === 'DENY' && !!head.headers.get('content-security-policy') && !head.headers.get('x-powered-by'));
let limited = 0;
for (let i = 0; i < 12; i++) if ((await call('/api/login', { method: 'POST', body: { username: 'x@x.com', password: 'y' } })).status === 429) limited++;
ok('login rate limit kicks in', limited > 0, `${limited} blocked`);

// wait for Alice's bulk to finish
for (let i = 0; i < 30; i++) { const j = (await call('/api/emails', { token: A })).data.find((x) => x.id === jA.data.id); if (j.status !== 'sending' && j.status !== 'pending') break; await sleep(1000); }
const aDone = (await call('/api/emails', { token: A })).data.find((x) => x.id === jA.data.id);
ok('Alice bulk finished 20/20', aDone.status === 'sent' && aDone.done === 20, `${aDone.status} ${aDone.done}`);
const usage = await call('/api/usage', { token: A });
ok("Alice's own daily counter (20 used of 50)", usage.data.email.sentToday === 20 && usage.data.email.dailyLimit === 50, JSON.stringify(usage.data.email));
const health = await call('/health');
ok('/health answers ok and reports the database', health.status === 200 && health.data.ok === true && health.data.db === 'ok', JSON.stringify(health.data));
console.log(`\n${pass} passed, ${fail} failed`);
