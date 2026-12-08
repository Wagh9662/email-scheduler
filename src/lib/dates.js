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

// Milliseconds APP_TZ is ahead of UTC at a moment (Asia/Kolkata: +5:30). 0 if the zone name is invalid.
function zoneOffsetMs(moment) {
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
      timeZone: config.APP_TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(moment).map(({ type, value }) => [type, value]));
    const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour) % 24, Number(parts.minute));
    return asUtc - Math.floor(moment.getTime() / 60000) * 60000;
  } catch {
    return 0;
  }
}

// The day key n days after (or before, n < 0) a day key.
const addDays = (dayKey, n) => new Date(Date.parse(`${dayKey}T12:00:00.000Z`) + n * 86400000).toISOString().slice(0, 10);

// The moment a local APP_TZ day starts, as a Date.
const dayStart = (dayKey) => new Date(Date.parse(`${dayKey}T00:00:00.000Z`) - zoneOffsetMs(new Date(`${dayKey}T12:00:00.000Z`)));

// The last `days` day keys up to today (oldest first).
const lastDayKeys = (days, now = new Date()) => {
  const today = todayKey(now);
  return Array.from({ length: days }, (_, index) => addDays(today, index - days + 1));
};

// "10:30" in APP_TZ for a moment.
function localTime(moment) {
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone: config.APP_TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(moment);
  } catch {
    return moment.toISOString().slice(11, 16);
  }
}

module.exports = { todayKey, addDays, dayStart, lastDayKeys, localTime, zoneOffsetMs };
