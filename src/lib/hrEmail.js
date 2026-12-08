// Small pure helpers to tell a real HR / recruiter address from portal, no-reply and alert senders.
const { isValidEmail } = require('./validate');

// Job portals: their addresses are never a company's HR contact.
const PORTAL_DOMAINS = [
  'naukri.com', 'indeed.com', 'linkedin.com', 'foundit.in', 'shine.com', 'monster.com', 'instahyre.com', 'apna.co',
  'hirist.tech', 'hirist.com', 'iimjobs.com', 'cutshort.io', 'wellfound.com', 'glassdoor.com', 'glassdoor.co.in',
  'timesjobs.com', 'freshersworld.com', 'internshala.com', 'naukrigulf.com', 'workindia.in', 'quikr.com',
];
const INDEED_ANY = /(^|\.)indeed\.[a-z]{2,}(\.[a-z]{2,})?$/i;
// Personal mailbox providers: the domain says nothing about the company.
const FREE_MAIL = /^(gmail|googlemail|yahoo|ymail|outlook|hotmail|live|msn|rediffmail|icloud|me|aol|proton|protonmail|zoho|gmx|mail)\./i;
// Automatic senders (no-reply, alerts, notifications, bounces).
const AUTOMATIC_LOCAL = /(no-?reply|do-?not-?reply|donotreply|alerts?|notifications?|notify|mailer-daemon|postmaster|bounces?|newsletter|updates?)/i;
const EMAIL_IN_TEXT = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,24}/g;

const domainOf = (email) => String(email || '').toLowerCase().split('@').pop();
const isPortalDomain = (domain) => INDEED_ANY.test(domain) || PORTAL_DOMAINS.some((portal) => domain === portal || domain.endsWith(`.${portal}`));
const isFreeMail = (domain) => FREE_MAIL.test(domain);

// True for an address worth suggesting as an HR contact.
function isUsableHrEmail(email) {
  const value = String(email || '').trim().toLowerCase();
  if (!isValidEmail(value)) return false;
  const [local, domain] = value.split('@');
  return !AUTOMATIC_LOCAL.test(local) && !isPortalDomain(domain);
}

// Longest text searched for addresses (one job card): longer input could make the pattern slow.
const MAX_TEXT_FOR_EMAILS = 5000;
// Every usable address in a piece of text, lower-cased, in order of appearance.
const emailsInText = (text) => [...new Set((String(text || '').slice(0, MAX_TEXT_FOR_EMAILS).match(EMAIL_IN_TEXT) || []).map((email) => email.toLowerCase()))].filter(isUsableHrEmail);

// The label that names the organisation in a domain: careers.acmetesting.co.in -> "acmetesting".
function companyLabelOf(domain) {
  const labels = String(domain || '').toLowerCase().split('.').filter(Boolean);
  if (labels.length < 2) return '';
  const generic = new Set(['co', 'com', 'org', 'net', 'ac', 'gov', 'edu', 'in', 'uk', 'us']);
  let index = labels.length - 2;
  while (index > 0 && generic.has(labels[index])) index -= 1;
  return labels[index].replace(/[^a-z0-9]/g, '');
}

// Words at the END of a company name that do not identify it ("Acme Testing Pvt Ltd" -> "acme testing").
const NAME_SUFFIXES = new Set(['pvt', 'private', 'ltd', 'limited', 'llp', 'inc', 'technologies', 'solutions', 'services', 'india']);

// Normalized company name used to match the same company across portals and emails.
function companyKey(name) {
  const words = String(name || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  while (words.length > 1 && NAME_SUFFIXES.has(words[words.length - 1])) words.pop();
  return words.join(' ');
}

module.exports = { PORTAL_DOMAINS, domainOf, isPortalDomain, isFreeMail, isUsableHrEmail, emailsInText, companyLabelOf, companyKey };
