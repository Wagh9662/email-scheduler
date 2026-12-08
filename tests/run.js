// Runs every test suite against a throw-away database. Usage: npm test
// - MongoDB: TEST_MONGODB_URI if set (e.g. a CI service), otherwise an in-memory MongoDB.
// - Mail: a local fake SMTP server on port 2525 (reused if one is already running).
// - HTTP suites get a fresh database and a fresh server each (rate limits start at zero).
const path = require('path');
const { spawn } = require('child_process');
const { MongoClient } = require('mongodb');
const { startFakeSmtp } = require('./helpers/fake-smtp');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT || 4999);
const SMTP_PORT = 2525;
const DB_NAME = 'email_scheduler_test';
const ADMIN = { user: 'admin@test.local', password: 'Admin@123', name: 'Test Admin' };

const SUITES = [
  { name: 'API', file: 'suites/api.test.mjs', http: true },
  { name: 'Invites', file: 'suites/invite.test.mjs', http: true },
  { name: 'Password reset', file: 'suites/password.test.mjs', http: true },
  { name: 'Apply with resume', file: 'suites/apply.test.mjs', http: true },
  { name: 'Job finder', file: 'suites/jobfinder.test.js' },
  { name: 'Job finder phase 3', file: 'suites/jobfinder-phase3.test.js' },
  { name: 'Alert parsers', file: 'suites/parsers.test.js' },
  { name: 'Maintenance', file: 'suites/maintenance.test.js' },
];

const serverEnv = (mongoUri) => ({
  ...process.env,
  NODE_ENV: 'test', RENDER: '', PORT: String(PORT),
  MONGODB_URI: mongoUri, MONGODB_DB: DB_NAME,
  APP_USER: ADMIN.user, APP_PASSWORD: ADMIN.password, SESSION_SECRET: 'test-secret-only',
  INVITE_CODE: 'JOIN2026', ALLOW_PRIVATE_SMTP_FOR_TESTS: 'true', SEND_DELAY_MS: '300',
  SMTP_HOST: '127.0.0.1', SMTP_PORT: String(SMTP_PORT), SMTP_SECURE: 'false', SMTP_USER: 't', SMTP_PASS: 't',
  MAIL_FROM: `${ADMIN.name} <${ADMIN.user}>`, MAIL_SENDERS: '',
});
const suiteEnv = (mongoUri) => ({
  ...serverEnv(mongoUri), BASE_URL: `http://127.0.0.1:${PORT}`,
  TEST_ADMIN_USER: ADMIN.user, TEST_ADMIN_PASSWORD: ADMIN.password, TEST_ADMIN_NAME: ADMIN.name,
});

async function dropDatabase(mongoUri) {
  const client = await MongoClient.connect(mongoUri);
  try { await client.db(DB_NAME).dropDatabase(); } finally { await client.close(); }
}

async function startServer(mongoUri) {
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: serverEnv(mongoUri), stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 60; i += 1) {
    try { if ((await fetch(`http://127.0.0.1:${PORT}/health`)).ok) return { child, log: () => log }; } catch { /* not up yet */ }
    if (child.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  child.kill();
  throw new Error(`Server did not start:\n${log}`);
}

function runSuite(file, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(__dirname, file)], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; process.stdout.write(d); });
    child.on('close', (code) => {
      const m = out.match(/(\d+) passed, (\d+) failed/);
      resolve({ code, passed: m ? Number(m[1]) : 0, failed: m ? Number(m[2]) : 1 });
    });
  });
}

(async () => {
  let memory = null;
  let mongoUri = process.env.TEST_MONGODB_URI;
  if (!mongoUri) {
    const { MongoMemoryServer } = require('mongodb-memory-server');
    memory = await MongoMemoryServer.create();
    mongoUri = memory.getUri();
  }
  // Users' own SMTP may only use ports 25/465/587/2525, so the fake server must be on 2525.
  // If the dev server (npm run dev) already runs one there, reuse it.
  const smtp = await startFakeSmtp(SMTP_PORT).catch((error) => {
    if (error.code !== 'EADDRINUSE') throw error;
    console.log(`(port ${SMTP_PORT} busy – using the fake SMTP server that is already running)`);
    return { close: async () => {} };
  });
  const results = [];
  try {
    for (const suite of SUITES) {
      console.log(`\n===== ${suite.name} =====`);
      await dropDatabase(mongoUri);
      const server = suite.http ? await startServer(mongoUri) : null;
      try {
        results.push({ ...suite, ...(await runSuite(suite.file, suiteEnv(mongoUri))) });
      } finally {
        if (server) {
          server.child.kill();
          if (/unhandled|TypeError|ReferenceError/i.test(server.log())) console.log(`\nServer log for ${suite.name}:\n${server.log()}`);
        }
      }
    }
  } finally {
    await smtp.close();
    if (memory) await memory.stop();
  }
  console.log('\n===== Summary =====');
  results.forEach((r) => console.log(`${r.failed || r.code ? 'FAIL' : 'ok  '}  ${r.name}: ${r.passed} passed, ${r.failed} failed`));
  const failed = results.some((r) => r.failed || r.code);
  console.log(failed ? '\nSome tests failed.' : `\nAll ${results.reduce((n, r) => n + r.passed, 0)} tests passed.`);
  process.exit(failed ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
