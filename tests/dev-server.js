// Local playground: in-memory MongoDB + fake SMTP + the app on http://localhost:3999, filled with demo data.
// Usage: npm run dev     (Ctrl+C to stop; everything is thrown away)
// Logins:  admin@test.local / Admin@123 (super admin)
//          priya@example.com / Demo@1234 (user with email set up, jobs, templates, Job finder)
//          kuldeep@example.com / Demo@1234 (inactive user)
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { startFakeSmtp } = require('./helpers/fake-smtp');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.DEV_PORT || 3999);
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = { user: 'admin@test.local', password: 'Admin@123' };
const DEMO_PASSWORD = 'Demo@1234';

const env = (mongoUri) => ({
  ...process.env, NODE_ENV: 'development', RENDER: '', PORT: String(PORT),
  MONGODB_URI: mongoUri, MONGODB_DB: 'email_scheduler_dev',
  APP_USER: ADMIN.user, APP_PASSWORD: ADMIN.password, SESSION_SECRET: 'dev-secret-only',
  INVITE_CODE: 'JOIN2026', ALLOW_PRIVATE_SMTP_FOR_TESTS: 'true', SEND_DELAY_MS: '500',
  SMTP_HOST: '127.0.0.1', SMTP_PORT: '2525', SMTP_SECURE: 'false', SMTP_USER: 't', SMTP_PASS: 't',
  MAIL_FROM: 'Rahul Wagh <admin@test.local>', MAIL_SENDERS: '',
});

async function call(pathname, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(BASE + pathname, { method, headers, body: body && JSON.stringify(body) });
  return res.json().catch(() => null);
}

async function seed(mongoUri) {
  const admin = (await call('/api/login', { method: 'POST', body: { username: ADMIN.user, password: ADMIN.password } })).token;
  const invite = (await call('/api/invite', { token: admin })).code;
  const priya = await call('/api/register', { method: 'POST', body: { name: 'Priya Shah', email: 'priya@example.com', password: DEMO_PASSWORD, invite } });
  const kuldeep = await call('/api/register', { method: 'POST', body: { name: 'Kuldeep Solanke', email: 'kuldeep@example.com', password: DEMO_PASSWORD, invite: (await call('/api/invite', { token: priya.token })).code } });
  await call(`/api/admin/users/${kuldeep.user.id}`, { method: 'PATCH', token: admin, body: { active: false } });
  await call('/api/settings', { method: 'PUT', token: priya.token, body: { mode: 'custom', dailyLimit: 100, smtp: { host: '127.0.0.1', port: 2525, secure: 'auto', user: 'priya', pass: 'demo', fromEmail: 'priya@example.com', fromName: 'Priya Shah' } } });
  await call('/api/templates', { method: 'PUT', token: priya.token, body: { templates: [
    { name: 'HR list – Mumbai', to: ['hr@acme.example', 'jobs@beta.example'], subject: 'Application for QA Engineer – Priya Shah', body: 'Dear Hiring Team,\n\nPlease find my resume attached.\n\nRegards,\nPriya' },
    { name: 'Follow-up', to: ['hr@acme.example'], subject: 'Following up on my application', body: 'Hello,\n\nI wanted to follow up on my application.\n\nThanks,\nPriya' },
  ] } });
  const soon = (minutes) => new Date(Date.now() + minutes * 60000).toISOString();
  const send = (fields) => {
    const form = new FormData();
    Object.entries(fields).forEach(([k, v]) => form.append(k, v));
    return fetch(`${BASE}/api/emails`, { method: 'POST', headers: { Authorization: `Bearer ${priya.token}` }, body: form });
  };
  await send({ to: 'hr@acme.example', subject: 'Application for QA Engineer – Priya Shah', body: 'Dear Hiring Team,\n\nResume attached.\n\nPriya', sendAt: soon(0.1) });
  await send({ to: 'jobs@beta.example, careers@gamma.example', subject: 'Application – Software Tester', body: 'Hello,\n\nPlease consider my application.\n\nPriya', sendAt: soon(90), separate: 'true' });
  await call('/api/jobfinder/settings', { method: 'PUT', token: priya.token, body: { enabled: false, gmail: 'priya.demo@gmail.com', password: 'abcd efgh ijkl mnop', keywords: 'qa, tester, automation, selenium', cities: 'mumbai, pune', exclude: 'voice', experienceYears: 3, reportVia: 'whatsapp' } });

  // Job finder posts from the synthetic alert samples, written straight to the database
  const { MongoClient } = require('mongodb');
  const { parseAlert } = require('../src/services/jobfinder/parsers');
  const { scoreJob } = require('../src/services/jobfinder/matcher');
  const profile = { keywords: ['qa', 'tester', 'automation', 'selenium'], cities: ['mumbai', 'pune'], exclude: ['voice'], experienceYears: 3, remoteOk: true };
  const posts = require('./fixtures/alerts.json').flatMap((a) => parseAlert({ ...a, date: new Date() })).map((job) => {
    const s = scoreJob(job, profile);
    return { id: crypto.createHash('sha1').update(`${priya.user.id}|${job.portal}|${job.externalId}`).digest('hex').slice(0, 24), userId: priya.user.id, ...job,
      receivedAt: new Date(), createdAt: new Date(), status: 'new', score: s.score, matched: s.matched, reasons: s.reasons, scam: s.scam, excluded: s.excluded,
      salaryLpa: s.salaryLpa, seniority: s.seniority, alsoOn: [], groupKey: `${job.title.toLowerCase()}|${job.company.toLowerCase()}` };
  });
  const client = await MongoClient.connect(mongoUri);
  await client.db('email_scheduler_dev').collection('job_posts').insertMany(posts);
  await client.close();
}

(async () => {
  const memory = await MongoMemoryServer.create();
  const smtp = await startFakeSmtp(2525).catch(() => ({ close: async () => {} }));
  const server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: env(memory.getUri()), stdio: 'inherit' });
  const stop = async () => { server.kill(); await smtp.close(); await memory.stop(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  for (let i = 0; i < 60; i += 1) {
    try { if ((await fetch(`${BASE}/health`)).ok) break; } catch { /* starting */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  await seed(memory.getUri());
  console.log(`\nDev server ready: http://localhost:${PORT}`);
  console.log(`  super admin: ${ADMIN.user} / ${ADMIN.password}`);
  console.log(`  user:        priya@example.com / ${DEMO_PASSWORD}   (inactive: kuldeep@example.com)`);
})().catch((error) => { console.error(error); process.exit(1); });
