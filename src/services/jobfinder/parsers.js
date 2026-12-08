// Reads job-alert emails from job portals and returns one clean record per job.
// Known portals get exact parsing; any other sender falls back to a generic "job links" reader.
const cheerio = require('cheerio');

const clean = (text) => String(text || '').replace(/\s+/g, ' ').replace(/͏|‌| /g, ' ').trim();
const SALARY_WORDS = /(₹|\brs\.?(?=\s|\d)|\binr\b|\blpa\b|\blacs?\b|\blakhs?\b|per (month|annum|year)|a (month|year)|\/month|\bpa\b|\bctc\b)/i;
const isSalary = (text) => /\d/.test(text) && SALARY_WORDS.test(text);
// The first piece of a card is the title, so the salary is looked for after it.
const salaryIn = (texts) => texts.slice(1).find(isSalary) || '';
const TAG_WORDS = /^(easily apply|easy apply|just posted|actively recruiting|apply|new|urgently hiring|hiring multiple candidates|be an early applicant|promoted|\d+ (day|days|hour|hours) ago)$/i;

// All text pieces inside an element, in reading order.
function pieces($, el) {
  const out = [];
  $(el).find('*').addBack().contents().each((_, node) => {
    if (node.type === 'text') {
      const text = clean(node.data);
      if (text) out.push(text);
    }
  });
  return out;
}

// Climbs from a job link to the biggest element that still belongs to this one job.
function cardOf($, anchor, isJobLink, keyOf, maxUp = 8) {
  const key = keyOf($(anchor).attr('href'));
  let box = $(anchor);
  for (let i = 0; i < maxUp; i += 1) {
    const parent = box.parent();
    if (!parent.length) break;
    const otherJob = parent.find('a[href]').toArray().some((a) => isJobLink($(a).attr('href')) && keyOf($(a).attr('href')) !== key);
    if (otherJob) break;
    box = parent;
  }
  return box;
}

// Collects one card per job link (several links can point to the same job).
function collect($, isJobLink, keyOf) {
  const cards = new Map();
  $('a[href]').each((_, a) => {
    const href = $(a).attr('href');
    if (!isJobLink(href)) return;
    const key = keyOf(href);
    if (key && !cards.has(key)) cards.set(key, { key, href, card: cardOf($, a, isJobLink, keyOf), anchor: a });
  });
  return [...cards.values()];
}

const paramOf = (href, name) => { try { return new URL(href).searchParams.get(name); } catch { return null; } };
const splitTags = (texts) => ({ tags: texts.filter((t) => TAG_WORDS.test(t)), rest: texts.filter((t) => !TAG_WORDS.test(t)) });

// ---------- Indeed ----------
function indeed($) {
  const isJob = (href) => /indeed\.[a-z.]+\/(rc\/clk|pagead\/clk|viewjob)/i.test(href || '') && !!paramOf(href, 'jk');
  return collect($, isJob, (href) => paramOf(href, 'jk')).map(({ key, href, card }) => {
    const { tags, rest } = splitTags(pieces($, card));
    const salary = salaryIn(rest);
    const [title, company, location] = rest.filter((t) => t !== salary);
    const host = (() => { try { return new URL(href).host; } catch { return 'in.indeed.com'; } })();
    return { portal: 'indeed', externalId: key, title, company, location, salary, tags, url: `https://${host}/viewjob?jk=${encodeURIComponent(key)}` };
  });
}

// ---------- LinkedIn ----------
function linkedin($) {
  const idOf = (href) => ((href || '').match(/linkedin\.com\/(?:comm\/)?jobs\/view\/(\d+)/) || [])[1] || null;
  return collect($, (href) => !!idOf(href), idOf).map(({ key, card }) => {
    const { tags, rest } = splitTags(pieces($, card));
    const title = rest[0];
    const line = rest.find((t) => t.includes(' · ')) || rest[1] || '';
    const [company, ...where] = line.split(' · ');
    const location = where.join(' · ');
    const workplace = (location.match(/\((Remote|On-site|Hybrid)\)/i) || [])[1] || '';
    return {
      portal: 'linkedin', externalId: key, title, company: clean(company), location: clean(location.replace(/\((Remote|On-site|Hybrid)\)/i, '')),
      salary: salaryIn(rest), tags: workplace ? [...tags, workplace] : tags, url: `https://www.linkedin.com/jobs/view/${key}/`,
    };
  });
}

// ---------- Naukri ----------
function naukri($) {
  const isJob = (href) => /naukri\.com\/(jd|job-listings)/i.test(href || '');
  const keyOf = (href) => ((href || '').match(/-(\d{9,15})(?:[/?#]|$)/) || [])[1] || (href || '').replace(/[?#].*$/, '');
  return collect($, isJob, keyOf).map(({ key, href, card }) => {
    const { tags, rest } = splitTags(pieces($, card));
    const salary = salaryIn(rest);
    const texts = rest.filter((t) => t !== salary && !/^\d(\.\d)?$/.test(t)); // drop the company rating ("3.1")
    const [title, company, location] = texts;
    const exp = (href.match(/-(\d+)-to-(\d+)-years/) || []);
    return {
      portal: 'naukri', externalId: key, title, company, location, salary, tags,
      experience: exp.length ? `${exp[1]}-${exp[2]} yrs` : '', url: href.replace(/[?#].*$/, ''),
    };
  });
}

// ---------- any other portal: job-looking links with a sensible title ----------
function generic($, portal) {
  const isJob = (href) => /^https?:\/\//i.test(href || '') && /(job|jobs|career|careers|vacanc|opening|position|\/jd\/)/i.test(href)
    && !/(unsubscribe|settings|preferences|privacy|help|login|signin|sign-in|alerts?\/manage|search\?|\/jobs\/?$)/i.test(href);
  const keyOf = (href) => (href || '').replace(/[?#].*$/, '');
  return collect($, isJob, keyOf).map(({ key, href, card, anchor }) => {
    const { tags, rest } = splitTags(pieces($, card));
    const title = clean($(anchor).text()) || rest[0];
    const others = rest.filter((t) => t !== title);
    return { portal, externalId: key, title, company: others[0] || '', location: others[1] || '', salary: others.find(isSalary) || '', tags, url: href };
  }).filter((job) => job.title && job.title.length >= 6 && job.title.length <= 120 && !/^(view|see|apply|more|click)/i.test(job.title));
}

const PORTALS = [
  { name: 'indeed', match: /indeed\.com$/i, parse: indeed },
  { name: 'linkedin', match: /linkedin\.com$/i, parse: linkedin },
  { name: 'naukri', match: /naukri\.com$/i, parse: naukri },
];
// Senders that count as job alerts (used to search the mailbox). Extend freely.
const ALERT_SENDERS = [
  'jobalert.indeed.com', 'indeed.com', 'jobalerts-noreply@linkedin.com', 'jobs-noreply@linkedin.com', 'naukrialerts@naukri.com', 'naukri.com',
  'foundit.in', 'monster.com', 'shine.com', 'instahyre.com', 'apna.co', 'hirist.tech', 'hirist.com', 'iimjobs.com', 'cutshort.io',
  'wellfound.com', 'glassdoor.com', 'glassdoor.co.in', 'timesjobs.com', 'freshersworld.com', 'internshala.com',
];

const portalNameOf = (fromAddress) => {
  const domain = String(fromAddress || '').toLowerCase().split('@').pop();
  const known = PORTALS.find((p) => p.match.test(domain));
  if (known) return known;
  const name = domain.replace(/^(mail|email|alerts?|jobs?|noreply|no-reply|info|news)\./, '').split('.')[0] || 'other';
  return { name, parse: ($) => generic($, name) };
};

// Main entry: { from, html, date } -> list of jobs (empty when nothing job-like is found).
function parseAlert({ from, html, date }) {
  if (!html) return [];
  const portal = portalNameOf(from);
  const $ = cheerio.load(html);
  const receivedAt = new Date(date || Date.now()).toISOString();
  return portal.parse($)
    .map((job) => ({
      ...job,
      title: clean(job.title).slice(0, 160), company: clean(job.company).slice(0, 120), location: clean(job.location).slice(0, 120),
      salary: clean(job.salary).slice(0, 60), tags: [...new Set(job.tags || [])].slice(0, 6), receivedAt,
    }))
    .filter((job) => job.title && job.url);
}

module.exports = { parseAlert, portalNameOf, ALERT_SENDERS };
