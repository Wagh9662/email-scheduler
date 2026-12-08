// One-click applications from Job finder posts: one post (apply) or many (bulk apply with placeholders and a gap
// between sends). Both create normal scheduled email jobs through jobs.scheduleJobs (same checks, quota, caps
// and attachment storage as POST /api/emails), mark the posts 'applied' and remember the HR address as 'sent'.
const config = require('../../config');
const db = require('../../db');
const jobsSvc = require('../jobs');
const hrContacts = require('../hrContacts');
const jobfinder = require('./index');
const { str, escapeHtml, fieldError: err } = require('../../lib/validate');

const POST_ID = /^[a-f0-9]{24}$/;
const MAX_BULK = 50;
const DEFAULT_GAP_MINUTES = 3;

const isPostId = (value) => typeof value === 'string' && POST_ID.test(value);
const listText = (value) => (Array.isArray(value) ? value.map((item) => str(item, 254)).join(',') : str(value, 20000));
const flag = (value) => (value === true || value === 'true' ? 'true' : 'false');

// Marks the posts applied (with a follow-up reminder in 7 days), remembers every recipient as the company's
// HR contact ('sent') and feeds the learning counters: one call each.
async function afterApplied(userId, pairs) {
  // A follow-up email on a job already in Replied / Interview / Offer / Rejected must not move it back to Applied.
  const fresh = pairs.filter(({ post }) => !post.status || post.status === 'new' || post.status === 'ignored');
  await Promise.all([
    db.setJobPostsStatus(userId, fresh.map(({ post }) => post.id), 'applied'),
    jobfinder.recordLearning(userId, pairs.map(({ post }) => ({ post, status: 'applied' }))),
    hrContacts.rememberMany(userId, pairs.flatMap(({ post, job }) => job.to.map((email) => ({ company: post.company, email, source: 'sent' })))),
  ]);
}

// Apply to one post. input: { to, cc?, subject, body, isHtml?, documentIds?, sendAt?, fromEmail?, fromName?, timezone? }.
// Returns { job, sendNow } or { status, field, error }.
async function applyOne(user, postId, input = {}) {
  if (!isPostId(postId)) return { status: 404, error: 'Job not found.' };
  const [post] = await db.jobPostsByIds(user.id, [postId]);
  if (!post) return { status: 404, error: 'Job not found.' };
  const sendAt = str(input.sendAt, 40).trim();
  const body = {
    to: listText(input.to), cc: listText(input.cc), subject: input.subject, body: input.body, isHtml: flag(input.isHtml),
    fromEmail: input.fromEmail, fromName: input.fromName, timezone: input.timezone,
    ...(sendAt ? { sendAt } : { sendNow: 'true' }),
  };
  const result = await jobsSvc.scheduleJobs(user, { bodies: [body], documentIds: input.documentIds, extras: [{ jobPostId: post.id }] });
  if (!result.jobs) return result;
  const job = result.jobs[0];
  await afterApplied(user.id, [{ post, job }]);
  return { job, sendNow: result.sendNow };
}

// Replaces {title} {company} {location} {name}; values are escaped when the message is HTML.
function fillTemplate(template, values, isHtml) {
  return String(template).replace(/\{(title|company|location|name)\}/g, (match, key) => (isHtml ? escapeHtml(values[key]) : values[key]));
}

// Checks the bulk form. Returns { ids, subjectTemplate, bodyTemplate, isHtml, gapMinutes, startAt, startNow } or { status, field, error }.
function cleanBulkInput(input) {
  const ids = Array.isArray(input.postIds) ? [...new Set(input.postIds)] : null;
  if (!ids || !ids.length) return { status: 400, ...err('postIds', 'Choose at least one job.') };
  if (ids.length > MAX_BULK) return { status: 400, ...err('postIds', `Choose at most ${MAX_BULK} jobs at a time.`) };
  if (!ids.every(isPostId)) return { status: 400, ...err('postIds', 'Invalid job list.') };
  const subjectTemplate = str(input.subjectTemplate, config.MAX_SUBJECT + 1).trim();
  if (!subjectTemplate) return { status: 400, ...err('subject', 'Subject is required.') };
  const bodyTemplate = str(input.bodyTemplate, config.MAX_BODY_CHARS + 1);
  if (!bodyTemplate.trim()) return { status: 400, ...err('body', 'Message is required.') };
  const gapRaw = input.gapMinutes === undefined || input.gapMinutes === null || input.gapMinutes === '' ? DEFAULT_GAP_MINUTES : Number(input.gapMinutes);
  if (!Number.isInteger(gapRaw) || gapRaw < 1 || gapRaw > 60) return { status: 400, ...err('gapMinutes', 'Gap between emails must be 1 to 60 minutes.') };
  const startNow = !input.startAt;
  const startAt = startNow ? new Date() : new Date(str(input.startAt, 40));
  if (isNaN(startAt.getTime())) return { status: 400, ...err('startAt', 'Choose a valid start date and time.') };
  if (startAt.getTime() < Date.now() - 60 * 1000) return { status: 400, ...err('startAt', 'The start time is in the past.') };
  return { ids, subjectTemplate, bodyTemplate, isHtml: flag(input.isHtml), gapMinutes: gapRaw, startAt, startNow };
}

// Apply to many posts. Posts without an HR email (own or suggested) are skipped. Attachments (saved documents)
// are read once and stored once for all created jobs. Returns { created, skipped, jobs, sendNow } or { status, field, error }.
async function applyBulk(user, input = {}) {
  const form = cleanBulkInput(input);
  if (form.status) return form;
  const posts = hrContacts.withHrEmails(user.id, await db.jobPostsByIds(user.id, form.ids));
  const postById = new Map(posts.map((post) => [post.id, post]));
  const skipped = [];
  const chosen = [];
  for (const id of form.ids) {
    const post = postById.get(id);
    if (!post) skipped.push({ id, reason: 'Job not found.' });
    else if (['applied', 'replied', 'interview', 'offer', 'rejected'].includes(post.status)) skipped.push({ id, reason: 'Already applied – not sent again.' });
    else if (!post.hrEmail) skipped.push({ id, reason: 'No HR email known for this company.' });
    else chosen.push(post);
  }
  if (!chosen.length) return { created: 0, skipped, jobs: [], sendNow: false };
  const isHtml = form.isHtml === 'true';
  const name = str(user.name, 100);
  const bodies = chosen.map((post, index) => {
    const values = { title: post.title || '', company: post.company || '', location: post.location || '', name };
    const when = index === 0 && form.startNow
      ? { sendNow: 'true' }
      : { sendAt: new Date(form.startAt.getTime() + index * form.gapMinutes * 60000).toISOString() };
    return {
      to: post.hrEmail, subject: fillTemplate(form.subjectTemplate, values, false).replace(/[\r\n]+/g, ' '),
      body: fillTemplate(form.bodyTemplate, values, isHtml), isHtml: form.isHtml,
      fromEmail: input.fromEmail, fromName: input.fromName, timezone: input.timezone, ...when,
    };
  });
  const result = await jobsSvc.scheduleJobs(user, {
    bodies, documentIds: input.documentIds, extras: chosen.map((post) => ({ jobPostId: post.id })), allOrNothing: false,
  });
  if (!result.jobs) return result;
  for (const rejected of result.rejected) skipped.push({ id: chosen[rejected.index].id, reason: rejected.error });
  if (!result.jobs.length) {
    const first = result.rejected[0];
    return { status: first.status, field: first.field, error: first.error, skipped };
  }
  const postOfJob = new Map(chosen.map((post) => [post.id, post]));
  await afterApplied(user.id, result.jobs.map((job) => ({ job, post: postOfJob.get(job.jobPostId) })));
  return { created: result.jobs.length, skipped, jobs: result.jobs, sendNow: result.sendNow };
}

module.exports = { applyOne, applyBulk, fillTemplate, MAX_BULK };
