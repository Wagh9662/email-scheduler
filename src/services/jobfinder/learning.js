// Learns from what the user does with posts: titles and companies they apply to score a bit higher,
// ones they keep ignoring score a bit lower. Pure functions; the counters live on the user's job_finder
// settings (`learning`), capped so the cached document stays small.
const { companyKey } = require('../../lib/hrEmail');

const MAX_TOKENS = 200;
const MAX_COMPANIES = 200;
const MAX_BOOST = 10;
const POSITIVE = ['applied', 'interview', 'offer'];
const NEGATIVE = ['ignored'];
// Statuses that already counted as "the user liked this job" (so applied -> interview is not counted twice).
const LIKED = ['applied', 'interview', 'offer', 'replied', 'rejected'];
const STOP_WORDS = new Set(['and', 'or', 'of', 'the', 'for', 'in', 'at', 'to', 'a', 'an', 'with', 'on', 'job', 'jobs', 'urgent', 'hiring', 'opening', 'immediate', 'joiner', 'joiners', 'wfh', 'work', 'from', 'home']);

const emptyLearning = () => ({ tokens: {}, companies: {} });

// Meaningful lower-case words of a job title ("Senior QA Engineer (Manual)" -> ['senior', 'qa', 'engineer', 'manual']).
function titleTokens(title) {
  const words = String(title || '').toLowerCase().replace(/[^a-z0-9+#]+/g, ' ').trim().split(' ');
  return [...new Set(words.filter((word) => word.length >= 2 && !STOP_WORDS.has(word) && !/^\d+$/.test(word)))];
}

// The most one counter can reach, so a few old habits never outweigh newer ones forever.
const MAX_COUNT = 20;

// Which counter a status change feeds: 'applied' (positive), 'ignored' (negative) or null.
// learnedAs: kinds this post already counted for (stored on the post), so each post counts once per kind.
function kindOf(previousStatus, nextStatus, learnedAs = []) {
  let kind = null;
  if (POSITIVE.includes(nextStatus) && !LIKED.includes(previousStatus)) kind = 'applied';
  else if (NEGATIVE.includes(nextStatus) && previousStatus !== 'ignored') kind = 'ignored';
  return kind && !(learnedAs || []).includes(kind) ? kind : null;
}
// The learnedAs mark a status change stores on the post (same write as the status), or undefined.
const learnKindFor = (status) => (POSITIVE.includes(status) ? 'applied' : NEGATIVE.includes(status) ? 'ignored' : undefined);

// Keeps the most recently used entries (the last ones in insertion order: bump moves a used entry to the end),
// so new preferences can always come in and the oldest unused ones leave first. Counters are [applied, ignored].
function cap(counters, max) {
  const entries = Object.entries(counters);
  if (entries.length <= max) return counters;
  return Object.fromEntries(entries.slice(entries.length - max));
}

// Returns new counters after these changes: [{ post: { title, company, status, learnedAs? }, status: nextStatus }].
function addToLearning(learning, changes) {
  const next = { tokens: { ...((learning || {}).tokens || {}) }, companies: { ...((learning || {}).companies || {}) } };
  let touched = false;
  for (const { post, status } of changes) {
    const kind = kindOf(post.status, status, post.learnedAs);
    if (!kind) continue;
    touched = true;
    const slot = kind === 'applied' ? 0 : 1;
    const bump = (counters, key) => {
      const pair = counters[key] ? [...counters[key]] : [0, 0];
      pair[slot] = Math.min(MAX_COUNT, pair[slot] + 1);
      delete counters[key]; // re-inserted last = most recently used
      counters[key] = pair;
    };
    titleTokens(post.title).forEach((token) => bump(next.tokens, token));
    const key = companyKey(post.company);
    if (key) bump(next.companies, key);
  }
  if (!touched) return null;
  return { tokens: cap(next.tokens, MAX_TOKENS), companies: cap(next.companies, MAX_COMPANIES) };
}

// Score change for one job from the learned counters: { boost 0..10, penalty 0..10 }.
// A word or company counts as liked when applied to at least as often as ignored, and as disliked
// when ignored at least twice and never applied to.
function learningAdjustment(job, learning) {
  if (!learning) return { boost: 0, penalty: 0 };
  let boost = 0;
  let penalty = 0;
  const tokens = learning.tokens || {};
  for (const token of titleTokens(job.title)) {
    const [applied, ignored] = tokens[token] || [0, 0];
    if (applied > 0 && applied >= ignored) boost += Math.min(applied, 3);
    else if (!applied && ignored >= 2) penalty += Math.min(ignored, 3);
  }
  const [companyApplied, companyIgnored] = (learning.companies || {})[companyKey(job.company)] || [0, 0];
  if (companyApplied > 0 && companyApplied >= companyIgnored) boost += 4;
  else if (!companyApplied && companyIgnored >= 2) penalty += 4;
  return { boost: Math.min(MAX_BOOST, boost), penalty: Math.min(MAX_BOOST, penalty) };
}

module.exports = { titleTokens, addToLearning, learningAdjustment, emptyLearning, kindOf, learnKindFor, MAX_TOKENS, MAX_COMPANIES, MAX_COUNT };
