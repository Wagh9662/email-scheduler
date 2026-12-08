// Entry point: connect storage, upgrade old data, start the scheduler and WhatsApp sessions, then serve.
const config = require('./src/config');
const db = require('./src/db');
const scheduler = require('./src/services/scheduler');
const wa = require('./src/services/whatsapp');
const watchdog = require('./src/services/watchdog');
const jobfinder = require('./src/services/jobfinder');
const { createApp } = require('./src/app');

const USAGE_KEEP_DAYS = 60;

// One bad request or a network hiccup must never take the whole server down.
process.on('unhandledRejection', (reason) => console.error('[unhandledRejection]', reason && reason.message ? reason.message : reason));
process.on('uncaughtException', (error) => console.error('[uncaughtException]', error && error.message ? error.message : error));

async function main() {
  const storage = await db.init();
  const app = createApp();
  const server = app.listen(config.PORT, () => {
    console.log(`Email scheduler on port ${config.PORT} | storage: ${storage} | registration: ${config.INVITE_CODE ? 'invite code' : 'closed'}`);
  });
  server.requestTimeout = 120000;
  server.headersTimeout = 65000;
  await scheduler.start();
  watchdog.start(scheduler.isRunning);
  jobfinder.start();
  wa.autoStart().catch((error) => console.error('[whatsapp] auto start failed:', error.message));
  // Old daily send counters are not needed: drop them now and once a day.
  const pruneUsage = () => db.pruneDailyUsage(USAGE_KEEP_DAYS).catch((error) => console.error('[usage] prune failed:', error.message));
  pruneUsage();
  setInterval(pruneUsage, 24 * 3600 * 1000).unref();
}

main().catch((error) => {
  console.error('Failed to start:', error.message);
  process.exit(1);
});
