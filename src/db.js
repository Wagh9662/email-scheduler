// Data storage: MongoDB only (MONGODB_URI is required).
// Small collections are mirrored in memory so reads never hit the database in a loop;
// every write goes straight to MongoDB. Attachment files are NOT kept in memory.

const crypto = require('crypto');

// Collection names (one place, used everywhere through db.C.*)
const C = Object.freeze({
  USERS: 'users',
  JOBS: 'jobs',
  TEMPLATES: 'templates',
  USER_SETTINGS: 'user_settings',
  DAILY_USAGE: 'daily_usage',
  JOB_FINDER: 'job_finder', // per-user Job finder settings (small)
  DOCUMENTS: 'documents', // saved resumes etc. (metadata only, max 3 per user; bytes live in attachments)
  HR_CONTACTS: 'hr_contacts', // company -> HR email per user (capped per user)
});
const ATTACHMENTS = 'attachments';
const WA_AUTH = 'wa_auth'; // WhatsApp login keys per user (survive restarts; not kept in memory)
const JOB_POSTS = 'job_posts'; // jobs found in portal alert emails (can grow, so not kept in memory)
const CACHED = Object.values(C);

let mongoDb = null;
const cache = Object.fromEntries(CACHED.map((name) => [name, new Map()]));

// Every date is stored as a real BSON Date in MongoDB: fields named ...At or ...Until, and the day field
// 'date' of the daily counters (stored as that day's midnight UTC). Inside the app they stay ISO strings
// ('2026-12-08T10:15:00.000Z') and day keys ('2026-12-08'), so comparisons and JSON stay simple.
const DATE_KEY = /(At|Until)$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const toStored = (doc) => JSON.parse(
  JSON.stringify(doc, (key, value) => (key === 'cancelRequested' || key === '_id' ? undefined : value)),
  (key, value) => {
    if (DATE_KEY.test(key) && typeof value === 'string' && ISO_TIME.test(value)) return new Date(value);
    if (key === 'date' && typeof value === 'string' && DAY.test(value)) return new Date(`${value}T00:00:00.000Z`);
    return value;
  },
);
// Turns stored Dates back into ISO strings. Reports whether the document still had text dates (older data).
function fromStored(value, found = { textDate: false }) {
  if (Array.isArray(value)) value.forEach((item, index) => { value[index] = fromStored(item, found).value; });
  else if (value instanceof Date) return { value: value.toISOString(), found };
  else if (value && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) {
      if (key === 'date' && inner instanceof Date) { value[key] = inner.toISOString().slice(0, 10); continue; }
      if (DATE_KEY.test(key) && typeof inner === 'number' && inner > 1e12) { // older millisecond numbers
        found.textDate = true;
        value[key] = new Date(inner).toISOString();
        continue;
      }
      if ((DATE_KEY.test(key) && typeof inner === 'string' && ISO_TIME.test(inner))
        || (key === 'date' && typeof inner === 'string' && DAY.test(inner))) found.textDate = true;
      value[key] = fromStored(inner, found).value;
    }
  }
  return { value, found };
}
const collection = (name) => {
  if (!mongoDb) throw new Error('Database is not connected.');
  return mongoDb.collection(name);
};

async function init() {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set. Add your MongoDB Atlas connection string.');
  const { MongoClient } = require('mongodb');
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 20000, maxPoolSize: 50 });
  await client.connect();
  mongoDb = client.db(process.env.MONGODB_DB || 'email_scheduler');
  await Promise.all([...CACHED, ATTACHMENTS, WA_AUTH, JOB_POSTS].map((name) => collection(name).createIndex({ id: 1 }, { unique: true })));
  await Promise.all([
    collection(C.JOBS).createIndex({ userId: 1, status: 1 }),
    collection(C.USERS).createIndex({ email: 1 }),
    collection(C.DAILY_USAGE).createIndex({ date: 1 }),
    collection(WA_AUTH).createIndex({ uid: 1, key: 1 }),
    collection(JOB_POSTS).createIndex({ userId: 1, receivedAt: -1 }),
    collection(JOB_POSTS).createIndex({ userId: 1, status: 1, score: -1 }),
    collection(JOB_POSTS).createIndex({ userId: 1, groupKey: 1 }),
    collection(JOB_POSTS).createIndex({ userId: 1, status: 1, statusAt: -1 }),
    collection(JOB_POSTS).createIndex({ userId: 1, createdAt: -1 }),
  ]);
  const loaded = await Promise.all(CACHED.map((name) => collection(name).find({}, { projection: { _id: 0 } }).toArray()));
  const toUpgrade = await Promise.all(CACHED.map(async (name, index) => {
    const oldDocs = [];
    loaded[index].forEach((raw) => {
      const { value: doc, found } = fromStored(raw);
      cache[name].set(doc.id, doc);
      if (found.textDate) oldDocs.push(doc);
    });
    if (oldDocs.length) await putMany(name, oldDocs); // one-time upgrade: text dates become real Dates
    return oldDocs.length;
  }));
  const upgraded = toUpgrade.reduce((sum, count) => sum + count, 0);
  if (upgraded) console.log(`Converted text dates to Date values in ${upgraded} documents.`);
  return `mongodb (${mongoDb.databaseName})`;
}

// ---------- reads (memory) ----------
const all = (name) => [...cache[name].values()];
const get = (name, id) => cache[name].get(id) || null;
const find = (name, predicate) => all(name).filter(predicate);

// ---------- writes ----------
async function put(name, doc) {
  return (await putMany(name, [doc]))[0];
}
// Saves several documents with ONE database call.
async function putMany(name, docs) {
  if (!docs.length) return docs;
  for (const doc of docs) {
    if (!doc || !doc.id) throw new Error('db.putMany needs documents with an id');
    cache[name].set(doc.id, doc);
  }
  await collection(name).bulkWrite(
    docs.map((doc) => ({ replaceOne: { filter: { id: doc.id }, replacement: toStored(doc), upsert: true } })),
    { ordered: false },
  );
  return docs;
}
async function del(name, id) {
  return delMany(name, [id]);
}
async function delMany(name, ids) {
  if (!ids.length) return;
  ids.forEach((id) => cache[name].delete(id));
  await collection(name).deleteMany({ id: { $in: ids.map(String) } });
}

// ---------- attachment files (kept out of memory) ----------
async function putFile(id, buffer) {
  await collection(ATTACHMENTS).replaceOne({ id }, { id, data: buffer, size: buffer.length, createdAt: new Date() }, { upsert: true });
}
// Reads several attachment files with ONE database call.
async function getFiles(ids) {
  if (!ids.length) return new Map();
  const docs = await collection(ATTACHMENTS).find({ id: { $in: ids.map(String) } }).toArray();
  return new Map(docs.map((doc) => [doc.id, Buffer.from(doc.data.buffer || doc.data)]));
}
async function delFiles(ids) {
  if (!ids.length) return;
  await collection(ATTACHMENTS).deleteMany({ id: { $in: ids.map(String) } });
}

// ---------- WhatsApp login keys (one document per key; values are JSON text written by Baileys) ----------
const waDocId = (uid, key) => `${uid}:${key}`;
// Reads several keys of one user with ONE database call. Returns Map(key -> JSON text).
async function getWaAuth(uid, keys) {
  if (!keys.length) return new Map();
  const docs = await collection(WA_AUTH).find({ id: { $in: keys.map((key) => waDocId(uid, key)) } }).toArray();
  return new Map(docs.map((doc) => [doc.key, doc.data]));
}
// Saves and deletes several keys with ONE database call. entries: [key, JSON text or null to delete].
async function setWaAuth(uid, entries) {
  if (!entries.length) return;
  const updatedAt = new Date();
  await collection(WA_AUTH).bulkWrite(entries.map(([key, data]) => {
    const id = waDocId(uid, key);
    return data == null
      ? { deleteOne: { filter: { id } } }
      : { replaceOne: { filter: { id }, replacement: { id, uid, key, data, updatedAt }, upsert: true } };
  }), { ordered: false });
}
const clearWaAuth = (uid) => collection(WA_AUTH).deleteMany({ uid });
const linkedWaUsers = () => collection(WA_AUTH).distinct('uid', { key: 'creds' });

// ---------- Job finder posts ----------
const POST_STATUSES = ['new', 'applied', 'interview', 'offer', 'rejected', 'ignored', 'replied'];
// Statuses that mean the user applied (the first time one is set is kept as appliedAt).
const APPLIED_STATUSES = ['applied', 'replied', 'interview', 'offer', 'rejected'];
const FOLLOW_UP_DAYS = 7;
// Saves found jobs with ONE call. A job seen before keeps its status; its details and score are refreshed.
// "Also on" links are merged, never replaced. Returns the ids of the posts that were new.
async function upsertJobPosts(posts) {
  if (!posts.length) return [];
  const now = new Date();
  const result = await collection(JOB_POSTS).bulkWrite(posts.map((post) => {
    const { status, createdAt, alsoOn, ...fields } = post;
    return {
      updateOne: {
        filter: { id: post.id },
        update: {
          $set: toStored({ ...fields, updatedAt: now.toISOString() }),
          $setOnInsert: { status: status || 'new', createdAt: now },
          $addToSet: { alsoOn: { $each: (alsoOn || []).map(({ portal, url }) => ({ portal, url })) } },
        },
        upsert: true,
      },
    };
  }), { ordered: false });
  return Object.keys(result.upsertedIds || {}).map((index) => posts[Number(index)].id);
}
// Adds "also on <portal>" links to existing posts with ONE call. updates: [{ id, alsoOn: [{ portal, url }] }].
async function addJobPostLinks(updates) {
  if (!updates.length) return;
  await collection(JOB_POSTS).bulkWrite(updates.map(({ id, alsoOn }) => ({
    updateOne: { filter: { id }, update: { $addToSet: { alsoOn: { $each: alsoOn.map(({ portal, url }) => ({ portal, url })) } } } },
  })), { ordered: false });
}
// Posts of a user that belong to these groups (same title + company), ONE query.
async function jobPostsByGroupKeys(userId, groupKeys) {
  const keys = groupKeys.filter(Boolean); // posts without a group key (no company) are never grouped
  if (!keys.length) return [];
  return collection(JOB_POSTS).find({ userId, groupKey: { $in: keys } }, { projection: { _id: 0, id: 1, groupKey: 1, portal: 1, url: 1, alsoOn: 1 } }).toArray();
}
const SORTS = {
  score: { score: -1, receivedAt: -1 },
  salary: { 'salaryLpa.max': -1, score: -1, receivedAt: -1 }, // missing salaries sort last when descending
  newest: { receivedAt: -1, score: -1 },
};
// One page of a user's posts plus counts per status, with three queries in parallel.
// Extra filters: minSalaryLpa (posts without a known salary are then left out), since (received after),
// hideExcluded (no excluded posts).
async function findJobPosts(userId, {
  status = 'all', minScore = 0, search = '', portal = '', page = 1, pageSize = 30, sort = 'score', minSalaryLpa = 0, since = null, hideExcluded = false,
} = {}) {
  const filter = { userId };
  if (POST_STATUSES.includes(status)) filter.status = status;
  else if (status !== 'any') filter.status = { $ne: 'ignored' }; // 'all' = everything except ignored
  if (minScore > 0) filter.score = { $gte: minScore };
  if (minSalaryLpa > 0) filter['salaryLpa.max'] = { $gte: minSalaryLpa };
  if (since) filter.receivedAt = { $gte: since };
  if (hideExcluded) filter.excluded = { $ne: true };
  if (portal) filter.portal = portal;
  if (search) {
    const safe = new RegExp(String(search).slice(0, 80).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); // plain text search, never a pattern
    filter.$or = [{ title: safe }, { company: safe }, { location: safe }];
  }
  const size = Math.min(Math.max(parseInt(pageSize, 10) || 30, 5), 100);
  const [total, counts] = await Promise.all([
    collection(JOB_POSTS).countDocuments(filter),
    collection(JOB_POSTS).aggregate([{ $match: { userId } }, { $group: { _id: '$status', n: { $sum: 1 } } }]).toArray(),
  ]);
  // A page past the end (e.g. after jobs were hidden) shows the last page instead of an empty one.
  const pages = Math.max(1, Math.ceil(total / size));
  const current = Math.min(Math.max(parseInt(page, 10) || 1, 1), pages);
  const items = total ? await collection(JOB_POSTS).find(filter, { projection: { _id: 0 } }).sort(SORTS[sort] || SORTS.score).skip((current - 1) * size).limit(size).toArray() : [];
  return {
    items: items.map((item) => fromStored(item).value), total, page: current, pages,
    counts: Object.fromEntries(counts.map((c) => [c._id, c.n])),
  };
}
// The update (an aggregation pipeline) that sets a post's status and/or tracker fields.
// changes: { status?, notes?, interviewAt?, followUpAt?, learnedAs? } (dates as Date or null). Becoming 'applied'
// sets a follow-up reminder 7 days later unless one is set; the first applied-like status is kept as appliedAt.
// learnedAs ('applied' | 'ignored') is added to the post's learnedAs list in the same write, so the learning
// counters count each post at most once per kind.
function postChangePipeline(changes, now = new Date()) {
  const set = {};
  if ('notes' in changes) set.notes = { $literal: String(changes.notes) }; // $literal: text is never read as an expression
  if ('interviewAt' in changes) set.interviewAt = { $literal: changes.interviewAt };
  if ('followUpAt' in changes) set.followUpAt = { $literal: changes.followUpAt };
  if (changes.learnedAs === 'applied' || changes.learnedAs === 'ignored') {
    set.learnedAs = { $setUnion: [{ $ifNull: ['$learnedAs', []] }, { $literal: [changes.learnedAs] }] };
  }
  const { status } = changes;
  if (status) {
    if (!POST_STATUSES.includes(status)) throw new Error('Unknown status.');
    set.status = { $literal: status };
    set.statusAt = now;
    if (APPLIED_STATUSES.includes(status)) set.appliedAt = { $ifNull: ['$appliedAt', now] };
    if (status === 'applied' && !('followUpAt' in changes)) set.followUpAt = { $ifNull: ['$followUpAt', new Date(now.getTime() + FOLLOW_UP_DAYS * 86400000)] };
  }
  return [{ $set: set }];
}
// Changes one post of one user. Returns { before, after } or null when no such post belongs to the user.
async function updateJobPost(userId, id, changes) {
  const filter = { id: String(id), userId };
  const before = await collection(JOB_POSTS).findOneAndUpdate(filter, postChangePipeline(changes), { returnDocument: 'before', projection: { _id: 0 } });
  if (!before) return null;
  const after = await collection(JOB_POSTS).findOne(filter, { projection: { _id: 0 } });
  return { before: fromStored(before).value, after: fromStored(after).value };
}
async function setJobPostStatus(userId, id, status, { learnedAs } = {}) {
  if (!POST_STATUSES.includes(status)) throw new Error('Unknown status.');
  const result = await updateJobPost(userId, id, { status, learnedAs });
  return result ? result.after : null;
}
// Every post of a user with only the fields scoring needs (used when the user changes keywords).
async function jobPostsForScoring(userId) {
  const docs = await collection(JOB_POSTS).find({ userId }, { projection: { _id: 0, id: 1, title: 1, company: 1, location: 1, experience: 1, tags: 1, salary: 1 } }).toArray();
  return docs.map((doc) => fromStored(doc).value);
}
// Writes new scores for many posts with ONE call.
async function updateJobPostScores(updates) {
  if (!updates.length) return;
  await collection(JOB_POSTS).bulkWrite(updates.map(({ id, ...fields }) => ({ updateOne: { filter: { id }, update: { $set: fields } } })), { ordered: false });
}
// Posts found since a time, for the daily summary: one aggregate call.
async function jobPostStats(userId, since) {
  const [row] = await collection(JOB_POSTS).aggregate([
    { $match: { userId, createdAt: { $gte: since } } },
    { $group: { _id: null, found: { $sum: 1 }, strong: { $sum: { $cond: [{ $gte: ['$score', 70] }, 1, 0] } } } },
  ]).toArray();
  return { found: row ? row.found : 0, strong: row ? row.strong : 0 };
}
// The same for several users at once (daily summaries): counts plus the 3 best new jobs, ONE query.
async function jobPostStatsFor(userIds, since) {
  if (!userIds.length) return new Map();
  const rows = await collection(JOB_POSTS).aggregate([
    { $match: { userId: { $in: userIds }, createdAt: { $gte: since }, excluded: { $ne: true } } },
    { $sort: { score: -1 } },
    { $group: {
      _id: '$userId', found: { $sum: 1 }, strong: { $sum: { $cond: [{ $gte: ['$score', 70] }, 1, 0] } },
      top: { $push: { title: '$title', company: '$company', score: '$score', url: '$url' } },
    } },
    { $project: { found: 1, strong: 1, top: { $slice: ['$top', 3] } } },
  ]).toArray();
  return new Map(rows.map((row) => [row._id, { found: row.found, strong: row.strong, top: row.top }]));
}
const deleteJobPostsOf = (userId) => collection(JOB_POSTS).deleteMany({ userId });
// Several posts of one user by id, with ONE query (other users' ids never match).
async function jobPostsByIds(userId, ids) {
  if (!ids.length) return [];
  const docs = await collection(JOB_POSTS).find({ userId, id: { $in: ids.map(String) } }, { projection: { _id: 0 } }).toArray();
  return docs.map((doc) => fromStored(doc).value);
}
// Sets one status on many posts of one user with ONE call. onlyFrom: change only posts that are now in one
// of these statuses (e.g. a reply must not move an Interview post back). learnedAs: see postChangePipeline.
async function setJobPostsStatus(userId, ids, status, { onlyFrom = null, learnedAs } = {}) {
  if (!POST_STATUSES.includes(status)) throw new Error('Unknown status.');
  if (!ids.length) return 0;
  const filter = { userId, id: { $in: ids.map(String) } };
  if (Array.isArray(onlyFrom)) filter.status = { $in: onlyFrom.filter((value) => POST_STATUSES.includes(value)) };
  const result = await collection(JOB_POSTS).updateMany(filter, postChangePipeline({ status, learnedAs }));
  return result.matchedCount;
}
// Moves the follow-up date of many posts of one user to `when` (a Date), ONE call. userId null = any user
// (the daily reminder job, which works for several users at once with ids it read itself).
async function setJobPostsFollowUp(userId, ids, when) {
  if (!ids.length) return 0;
  const filter = { id: { $in: ids.map(String) } };
  if (userId) filter.userId = userId;
  const result = await collection(JOB_POSTS).updateMany(filter, { $set: { followUpAt: when } });
  return result.matchedCount;
}
const CLAIM_MINUTES = 10;
// Bulk apply: claims posts that are still 'new' / 'ignored' and not claimed by another request in the last
// CLAIM_MINUTES, with ONE conditional update, then reads back which ones this request got (ONE query).
// Two requests at the same time can never both claim the same post. Returns the claimed ids.
async function claimJobPosts(userId, ids) {
  if (!ids.length) return [];
  const now = new Date();
  const token = crypto.randomBytes(12).toString('hex');
  await collection(JOB_POSTS).updateMany({
    userId, id: { $in: ids.map(String) }, status: { $in: ['new', 'ignored'] },
    $or: [{ claimedAt: { $exists: false } }, { claimedAt: null }, { claimedAt: { $lt: new Date(now.getTime() - CLAIM_MINUTES * 60000) } }],
  }, { $set: { claimedAt: now, claimToken: token } });
  return collection(JOB_POSTS).distinct('id', { userId, claimToken: token });
}
// Gives claimed posts back (their email could not be scheduled), ONE call.
async function releaseJobPostClaims(userId, ids) {
  if (!ids.length) return;
  await collection(JOB_POSTS).updateMany({ userId, id: { $in: ids.map(String) } }, { $unset: { claimedAt: '', claimToken: '' } });
}
// Fields the tracker board shows (smaller reads than whole posts).
const TRACKER_FIELDS = ['id', 'status', 'title', 'company', 'location', 'url', 'portal', 'notes', 'interviewAt', 'followUpAt', 'statusAt',
  'appliedAt', 'receivedAt', 'createdAt', 'hrEmail', 'score', 'salary', 'salaryLpa', 'seniority', 'alsoOn'];
// A user's posts in these statuses for the tracker board, ONE aggregate: newest status change first, at most
// `perStatus` per status, plus the full count per status. Returns { posts, counts }.
async function jobPostsInStatuses(userId, statuses, perStatus = 50) {
  const projection = { _id: 0, ...Object.fromEntries(TRACKER_FIELDS.map((field) => [field, 1])) };
  const facets = Object.fromEntries(statuses.map((status, index) => [`s${index}`, [
    { $match: { status } }, { $sort: { statusAt: -1 } }, { $limit: perStatus }, { $project: projection },
  ]]));
  facets.counts = [{ $group: { _id: '$status', n: { $sum: 1 } } }];
  const [row] = await collection(JOB_POSTS).aggregate([{ $match: { userId, status: { $in: statuses } } }, { $facet: facets }]).toArray();
  const posts = statuses.flatMap((status, index) => (row[`s${index}`] || []).map((doc) => fromStored(doc).value));
  const counts = Object.fromEntries(statuses.map((status) => [status, 0]));
  (row.counts || []).forEach((item) => { counts[item._id] = item.n; });
  return { posts, counts };
}
// Activity of one user since a moment, in ONE aggregate: posts found and applied per local day (timeZone),
// per portal, totals and the keywords of applied posts. Older posts without appliedAt use statusAt.
async function jobPostActivity(userId, since, timeZone) {
  const appliedLike = { $in: ['$status', APPLIED_STATUSES] };
  const appliedTime = { $ifNull: ['$appliedAt', '$statusAt'] };
  const [row] = await collection(JOB_POSTS).aggregate([
    { $match: { userId, $or: [{ createdAt: { $gte: since } }, { appliedAt: { $gte: since } }, { status: { $in: APPLIED_STATUSES }, statusAt: { $gte: since } }] } },
    { $addFields: {
      foundDay: { $cond: [{ $gte: ['$createdAt', since] }, { $dateToString: { date: '$createdAt', format: '%Y-%m-%d', timezone: timeZone } }, null] },
      appliedDay: { $cond: [{ $and: [appliedLike, { $gte: [appliedTime, since] }] }, { $dateToString: { date: appliedTime, format: '%Y-%m-%d', timezone: timeZone } }, null] },
    } },
    { $addFields: {
      isFound: { $cond: [{ $ne: ['$foundDay', null] }, 1, 0] },
      isApplied: { $cond: [{ $ne: ['$appliedDay', null] }, 1, 0] },
    } },
    { $addFields: {
      isReplied: { $cond: [{ $and: [{ $eq: ['$isApplied', 1] }, { $in: ['$status', ['replied', 'interview', 'offer']] }] }, 1, 0] },
      isInterview: { $cond: [{ $and: [{ $eq: ['$isApplied', 1] }, { $in: ['$status', ['interview', 'offer']] }] }, 1, 0] },
      isOffer: { $cond: [{ $and: [{ $eq: ['$isApplied', 1] }, { $eq: ['$status', 'offer'] }] }, 1, 0] },
    } },
    { $facet: {
      found: [{ $match: { isFound: 1 } }, { $group: { _id: '$foundDay', n: { $sum: 1 } } }],
      applied: [{ $match: { isApplied: 1 } }, { $group: { _id: '$appliedDay', n: { $sum: 1 } } }],
      byPortal: [{ $group: { _id: '$portal', found: { $sum: '$isFound' }, applied: { $sum: '$isApplied' }, replied: { $sum: '$isReplied' } } }, { $sort: { found: -1, applied: -1 } }],
      totals: [{ $group: { _id: null, applied: { $sum: '$isApplied' }, replied: { $sum: '$isReplied' }, interviews: { $sum: '$isInterview' }, offers: { $sum: '$isOffer' } } }],
      keywords: [{ $match: { isApplied: 1 } }, { $unwind: '$matched' }, { $group: { _id: '$matched', n: { $sum: 1 } } }, { $sort: { n: -1, _id: 1 } }, { $limit: 10 }],
    } },
  ]).toArray();
  return row;
}
// Reminder candidates for several users with ONE query: interviews in [interviewFrom, interviewTo) and
// applied posts whose follow-up is due by followUpBy.
async function jobPostReminders(userIds, { interviewFrom, interviewTo, followUpBy }) {
  if (!userIds.length) return [];
  const docs = await collection(JOB_POSTS).find({
    userId: { $in: userIds },
    $or: [
      { interviewAt: { $gte: interviewFrom, $lt: interviewTo }, status: { $nin: ['rejected', 'ignored'] } },
      { status: 'applied', followUpAt: { $lte: followUpBy } },
    ],
  }, { projection: { _id: 0, id: 1, userId: 1, title: 1, company: 1, url: 1, status: 1, interviewAt: 1, followUpAt: 1, appliedAt: 1 } }).limit(5000).toArray();
  return docs.map((doc) => fromStored(doc).value);
}
// Distinct company names of a user's posts (for matching HR senders to companies), ONE query.
const jobPostCompanies = (userId) => collection(JOB_POSTS).distinct('company', { userId });
// Users with posts scored by an older matcher version (or never by Phase 3): one distinct query.
const usersWithOldJobPosts = (version) => collection(JOB_POSTS).distinct('userId', { scoreVersion: { $ne: version } });
const deleteOldJobPosts = (before) => collection(JOB_POSTS).deleteMany({ receivedAt: { $lt: before }, status: { $in: ['new', 'ignored'] } });

// Daily send counters older than this many days are no longer shown anywhere; drops them with one call.
// Day keys are YYYY-MM-DD text in memory, so plain text comparison orders them by date.
async function pruneDailyUsage(keepDays = 60) {
  const oldestKept = new Date(Date.now() - keepDays * 86400000).toISOString().slice(0, 10);
  const oldIds = find(C.DAILY_USAGE, (record) => String(record.date) < oldestKept).map((record) => record.id);
  await delMany(C.DAILY_USAGE, oldIds);
  return oldIds.length;
}
// Cheap round trip for /health: tells whether MongoDB answers.
async function ping() {
  if (!mongoDb) throw new Error('Database is not connected.');
  await mongoDb.command({ ping: 1 });
}

// Removes everything in the connected database (used only by the automated tests on the test database).
async function dropDatabaseForTests() {
  if (!/_test$/.test(mongoDb.databaseName)) throw new Error('Refusing to drop a non-test database.');
  await mongoDb.dropDatabase();
}

module.exports = {
  C, init, all, get, find, put, putMany, del, delMany, putFile, getFiles, delFiles,
  getWaAuth, setWaAuth, clearWaAuth, linkedWaUsers,
  upsertJobPosts, findJobPosts, setJobPostStatus, jobPostStats, jobPostStatsFor, jobPostsForScoring, updateJobPostScores, deleteJobPostsOf, deleteOldJobPosts, POST_STATUSES,
  jobPostsByIds, setJobPostsStatus, setJobPostsFollowUp, claimJobPosts, releaseJobPostClaims, jobPostCompanies, APPLIED_STATUSES, FOLLOW_UP_DAYS,
  addJobPostLinks, jobPostsByGroupKeys, updateJobPost, jobPostsInStatuses, jobPostActivity, jobPostReminders, usersWithOldJobPosts,
  pruneDailyUsage, ping, dropDatabaseForTests,
};
