// Calendar-day keys shared by every daily counter (email and WhatsApp quotas), so they all reset at the same
// local midnight of config.APP_TZ (Asia/Kolkata) instead of at UTC midnight.
const config = require('../config');

// 'YYYY-MM-DD' of the given moment in APP_TZ (falls back to UTC if the time zone name is invalid).
function todayKey(now = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: config.APP_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

module.exports = { todayKey };
