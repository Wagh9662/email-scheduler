// HR contacts: which email address to apply to for a company, per user. Learned from job-alert emails
// ('alert'), recruiters in the user's Gmail ('gmail'), applications sent from this app ('sent'), or typed
// by the user ('manual'). Kept in the cached `hr_contacts` collection (capped per user), so suggestions
// for a whole page of jobs are computed in memory with no database call.
const crypto = require('crypto');
const db = require('../db');
const { str, isValidEmail, fieldError: err } = require('../lib/validate');
const { isUsableHrEmail, isFreeMail, domainOf, companyLabelOf } = require('../lib/hrEmail');

const SOURCES = ['manual', 'sent', 'alert', 'gmail']; // best first
const MAX_PER_USER = 1000;
// Words at the END of a company name that do not identify it ("Acme Testing Pvt Ltd" -> "acme testing").
const NAME_SUFFIXES = new Set(['pvt', 'private', 'ltd', 'limited', 'llp', 'inc', 'technologies', 'solutions', 'services', 'india']);

// Normalized company name used to match the same company across portals and emails.
function companyKey(name) {
  const words = String(name || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  while (words.length > 1 && NAME_SUFFIXES.has(words[words.length - 1])) words.pop();
  return words.join(' ');
}

const contactId = (userId, key, email) => crypto.createHash('sha1').update(`${userId}|${key}|${email}`).digest('hex').slice(0, 24);
const rankOf = (source) => (SOURCES.includes(source) ? SOURCES.indexOf(source) : SOURCES.length);
const contactsOf = (userId) => db.find(db.C.HR_CONTACTS, (contact) => contact.userId === userId);
const publicContact = ({ userId, ...rest }) => rest;
// Better source first, then newest.
const byPreference = (a, b) => rankOf(a.source) - rankOf(b.source) || String(b.updatedAt).localeCompare(String(a.updatedAt));

// Saves many { company, email, source } for one user with ONE database call. A known contact keeps its best
// source and gets a fresh updatedAt. Unusable addresses (no-reply, portals) are skipped. Returns saved contacts.
async function rememberMany(userId, entries) {
  const now = new Date().toISOString();
  const changed = new Map();
  for (const entry of entries || []) {
    const email = str(entry.email, 254).trim().toLowerCase();
    const company = str(entry.company, 120).replace(/\s+/g, ' ').trim();
    const key = companyKey(company);
    const source = SOURCES.includes(entry.source) ? entry.source : 'manual';
    if (!key || !isUsableHrEmail(email)) continue;
    const id = contactId(userId, key, email);
    const known = changed.get(id) || db.get(db.C.HR_CONTACTS, id);
    changed.set(id, known
      ? { ...known, source: rankOf(source) < rankOf(known.source) ? source : known.source, updatedAt: now }
      : { id, userId, company, companyKey: key, email, source, updatedAt: now });
  }
  const docs = [...changed.values()];
  await db.putMany(db.C.HR_CONTACTS, docs);
  await trim(userId);
  return docs;
}
const remember = async (userId, company, email, source) => (await rememberMany(userId, [{ company, email, source }]))[0] || null;

// Keeps each user's list bounded: drops the least useful (worst source, oldest) beyond MAX_PER_USER; manual ones stay.
async function trim(userId) {
  const mine = contactsOf(userId);
  if (mine.length <= MAX_PER_USER) return;
  const extra = mine.sort(byPreference).slice(MAX_PER_USER).filter((contact) => contact.source !== 'manual');
  await db.delMany(db.C.HR_CONTACTS, extra.map((contact) => contact.id));
}

// Best address per company for a list of company names, in ONE pass over the user's cached contacts.
// Returns Map(companyKey -> { email, source }).
function suggestFor(userId, companies) {
  const wanted = new Set((companies || []).map(companyKey).filter(Boolean));
  const best = new Map();
  for (const contact of contactsOf(userId)) {
    if (!wanted.has(contact.companyKey)) continue;
    const current = best.get(contact.companyKey);
    if (!current || byPreference(contact, current) < 0) best.set(contact.companyKey, contact);
  }
  return new Map([...best].map(([key, contact]) => [key, { email: contact.email, source: contact.source }]));
}
// Best address for one company, or null.
const suggest = (userId, company) => suggestFor(userId, [company]).get(companyKey(company)) || null;

// HR email for each post: the one in the alert itself, else the best saved contact. Adds hrEmail + hrEmailSource.
function withHrEmails(userId, posts) {
  const suggestions = suggestFor(userId, posts.filter((post) => !post.hrEmail).map((post) => post.company));
  return posts.map((post) => {
    if (post.hrEmail) return { ...post, hrEmailSource: 'post' };
    const found = suggestions.get(companyKey(post.company));
    return { ...post, hrEmail: found ? found.email : '', hrEmailSource: found ? found.source : null };
  });
}

// Matches Gmail senders ({ email, name, domain }) to company names by the domain's main label:
// acmetesting.com <-> "Acme Testing Pvt Ltd". Personal mail domains are skipped. Returns [{ company, email }].
function matchSenders(senders, companies) {
  const keyed = [...new Set(companies || [])].map((company) => {
    const key = companyKey(company);
    return { company, compact: key.replace(/ /g, ''), words: key.split(' ').filter((word) => word.length >= 3) };
  }).filter((item) => item.compact.length >= 3);
  const matches = [];
  for (const sender of senders || []) {
    const domain = sender.domain || domainOf(sender.email);
    if (!domain || isFreeMail(domain) || !isUsableHrEmail(sender.email)) continue;
    const label = companyLabelOf(domain);
    if (label.length < 3) continue;
    const hit = keyed.find((item) => label === item.compact
      || (item.compact.length >= 4 && label.startsWith(item.compact))
      || (item.words.length > 0 && item.words.every((word) => label.includes(word))));
    if (hit) matches.push({ company: hit.company, email: sender.email });
  }
  return matches;
}

// ---------- the user's list (routes) ----------
function list(userId, { search = '', page = 1, pageSize = 30 } = {}) {
  const needle = str(search, 80).trim().toLowerCase();
  const all = contactsOf(userId)
    .filter((contact) => !needle || contact.company.toLowerCase().includes(needle) || contact.email.includes(needle))
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const size = Math.min(Math.max(parseInt(pageSize, 10) || 30, 5), 100);
  const pages = Math.max(1, Math.ceil(all.length / size));
  const current = Math.min(Math.max(parseInt(page, 10) || 1, 1), pages);
  return { items: all.slice((current - 1) * size, current * size).map(publicContact), total: all.length, page: current, pages };
}

// Adds (or upgrades to manual) a contact typed by the user. Returns { contact } or { error }.
async function add(userId, input) {
  const company = str(input && input.company, 121).trim();
  const email = str(input && input.email, 255).trim().toLowerCase();
  if (!companyKey(company)) return { error: err('company', 'Company name is required.') };
  if (company.length > 120) return { error: err('company', 'Company name is too long (max 120).') };
  if (!isValidEmail(email)) return { error: err('email', 'Enter a valid email address.') };
  if (!isUsableHrEmail(email)) return { error: err('email', 'Use a person\'s or company\'s address, not a no-reply or job portal address.') };
  return { contact: await remember(userId, company, email, 'manual') };
}

// Deletes one of the user's contacts. Returns false when it is not theirs.
async function remove(userId, id) {
  const contact = db.get(db.C.HR_CONTACTS, id);
  if (!contact || contact.userId !== userId) return false;
  await db.del(db.C.HR_CONTACTS, id);
  return true;
}
const forgetUser = (userId) => db.delMany(db.C.HR_CONTACTS, contactsOf(userId).map((contact) => contact.id));

module.exports = { SOURCES, companyKey, remember, rememberMany, suggest, suggestFor, withHrEmails, matchSenders, list, add, remove, forgetUser, publicContact };
