// Input checks shared by the routes (same email rules as public/app.js).
const EMAIL_RE = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24}$/;

const str = (v, max = 1000) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v)).slice(0, max);
const isValidEmail = (e) => typeof e === 'string' && e.length <= 254 && e.split('@')[0].length <= 64 && EMAIL_RE.test(e);
const parseList = (value) => str(value, 2_000_000).split(/[,;\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
function duplicatesIn(list) {
  const seen = new Set();
  const dup = new Set();
  for (const e of list) (seen.has(e) ? dup : seen).add(e);
  return [...dup];
}
const short = (list, n = 5) => list.slice(0, n).join(', ') + (list.length > n ? ` (+${list.length - n} more)` : '');
const fieldError = (field, error) => ({ field, error });
// Only plain ids (letters, digits, - and _) reach lookups, so nothing odd can be smuggled into queries.
const safeId = (v) => (typeof v === 'string' && /^[\w-]{1,64}$/.test(v) ? v : null);
const cleanName = (v, max = 70) => str(v, max + 1).trim();
const hasUnsafeHeaderChars = (v) => /[<>"\r\n]/.test(v);
// For any user-supplied text placed inside HTML we build (emails), so it is shown as text and never run.
const HTML_ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => HTML_ENTITIES[ch]);

module.exports = { EMAIL_RE, str, isValidEmail, parseList, duplicatesIn, short, fieldError, safeId, cleanName, hasUnsafeHeaderChars, escapeHtml };
