// Housekeeping rules checked directly on the test database: attachment quota counting, pruning old daily
// counters, and the scheduler dropping jobs whose owner was deleted.
const db = require('../../src/db');

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  -> ' + extra : ''}`); };
const MB = 1024 * 1024;

(async () => {
  await db.init();
  const jobsSvc = require('../../src/services/jobs');
  const auth = require('../../src/auth');
  const user = await auth.register({ name: 'Quota User', email: 'quota.user@example.com', password: 'Str0ng@Pass' });
  const file = (fileId, size, extra = {}) => ({ filename: `${fileId}.pdf`, size, contentType: 'application/pdf', fileId, ...extra });
  const job = (id, status, attachments) => ({ id, userId: user.id, status, channel: 'email', to: ['a@b.co'], cc: [], bcc: [], subject: 's', body: 'b', sendAt: new Date(Date.now() + 86400000).toISOString(), attachments }); // not due: the scheduler must not pick them up

  // ---------- attachment quota ----------
  await db.putMany(db.C.JOBS, [
    job('quota-1', 'pending', [file('f1', 4 * MB), file('f2', 1 * MB)]),
    job('quota-2', 'pending', [file('f1', 4 * MB)]), // a repeat sharing f1: counted once
    job('quota-3', 'sending', [file('f3', 2 * MB), file('f4', 9 * MB, { removed: true })]),
    job('quota-4', 'sent', [file('f5', 8 * MB)]), // finished: its files are already released
    { ...job('quota-5', 'pending', [file('f6', 3 * MB)]), userId: 'someone-else' },
  ]);
  ok('attachment usage counts unfinished jobs once per file', jobsSvc.attachmentBytesInUse(user.id) === 7 * MB, String(jobsSvc.attachmentBytesInUse(user.id) / MB));

  // ---------- old daily counters ----------
  const day = (daysAgo) => new Date(Date.now() - daysAgo * 86400000).toISOString().slice(0, 10);
  await db.putMany(db.C.DAILY_USAGE, [
    { id: `shared:${day(0)}`, key: 'shared', date: day(0), count: 1 },
    { id: `shared:${day(59)}`, key: 'shared', date: day(59), count: 1 },
    { id: `shared:${day(61)}`, key: 'shared', date: day(61), count: 1 },
    { id: `shared:${day(400)}`, key: 'shared', date: day(400), count: 1 },
  ]);
  const removed = await db.pruneDailyUsage(60);
  ok('daily counters older than 60 days removed, newer kept', removed === 2 && db.get(db.C.DAILY_USAGE, `shared:${day(59)}`) && !db.get(db.C.DAILY_USAGE, `shared:${day(61)}`), `removed ${removed}`);

  // ---------- daily counters use the app's local day (APP_TZ, Asia/Kolkata), not UTC ----------
  const { todayKey } = require('../../src/lib/dates');
  ok('day key follows Asia/Kolkata (20:00 UTC is already the next day)', todayKey(new Date('2026-12-08T20:00:00Z')) === '2026-12-09' && todayKey(new Date('2026-12-08T10:00:00Z')) === '2026-12-08');
  const wa = require('../../src/services/whatsapp');
  await db.put(db.C.DAILY_USAGE, { id: `wa:${user.id}:${todayKey()}`, key: `wa:${user.id}`, date: todayKey(), count: 3 });
  ok('WhatsApp counter is read under the same local day key as email', wa.remainingToday(user.id) === wa.DAILY_LIMIT - 3, String(wa.remainingToday(user.id)));

  // ---------- database ping (used by /health) ----------
  let pinged = true;
  try { await db.ping(); } catch { pinged = false; }
  ok('database ping works', pinged);

  // ---------- scheduler start-up: unfinished jobs of deleted accounts are removed ----------
  await db.put(db.C.JOBS, { ...job('orphan-1', 'sending', []), userId: 'deleted-user' });
  const scheduler = require('../../src/services/scheduler');
  await scheduler.start();
  ok('orphaned unfinished job removed at start-up', !db.get(db.C.JOBS, 'orphan-1'));
  ok("interrupted 'sending' job of a real user is queued again", db.get(db.C.JOBS, 'quota-3').status === 'pending');

  // ---------- a mail that went out is never sent again when counting the quota fails ----------
  const mailer = require('../../src/services/mailer');
  const sentTo = [];
  mailer.contextFor = async () => ({
    kind: 'custom', quotaKey: `u:${user.id}`, limit: 100, from: () => 'Quota User <quota.user@example.com>',
    transport: { sendMail: async (message) => { sentTo.push(message.to); return { messageId: '<test@x>' }; } },
  });
  mailer.remaining = () => 100;
  mailer.addUsed = async () => { throw new Error('daily_usage write failed'); };
  // The start-up re-queued quota-3 (due tomorrow); the jobs below are due now.
  await db.put(db.C.JOBS, { ...job('send-once', 'pending', []), sendAt: new Date().toISOString() });
  const finished = async (id) => {
    for (let i = 0; i < 40; i += 1) {
      const current = db.get(db.C.JOBS, id);
      if (current && ['sent', 'failed'].includes(current.status) && !scheduler.isRunning(current)) return current;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return db.get(db.C.JOBS, id);
  };
  scheduler.tick();
  const once = await finished('send-once');
  await new Promise((resolve) => setTimeout(resolve, 500));
  scheduler.tick();
  await new Promise((resolve) => setTimeout(resolve, 300));
  ok('quota counter failure after a send: job stays sent, mail sent once', once.status === 'sent' && db.get(db.C.JOBS, 'send-once').status === 'sent' && sentTo.length === 1, `${once.status} sent ${sentTo.length}x`);
  await db.put(db.C.JOBS, { ...job('send-each-once', 'pending', []), to: ['a1@b.co', 'a2@b.co'], separate: true, sendAt: new Date().toISOString() });
  sentTo.length = 0;
  scheduler.tick();
  const each = await finished('send-each-once');
  ok('quota counter failure in a one-by-one send: every recipient once, none marked failed', each.status === 'sent' && each.done === 2 && (each.failedList || []).length === 0 && sentTo.join() === 'a1@b.co,a2@b.co', `${each.status} ${sentTo.join()}`);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((error) => { console.error(error); console.log('\n0 passed, 1 failed'); process.exit(1); });
