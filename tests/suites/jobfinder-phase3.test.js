// Job finder phase 3: salary / seniority / synonyms / learning in the matcher, cross-portal grouping, list sort and
// filters, "new since last visit", bulk and single post changes, tracker, stats, instant alerts and reminders.
// Runs the real Express app in this process (so Gmail and WhatsApp can be stubbed) on the test database.
const { MongoClient } = require('mongodb');
const db = require('../../src/db');
const mailbox = require('../../src/services/jobfinder/mailbox');
const wa = require('../../src/services/whatsapp');
const { scoreJob, salaryLpa, seniorityOf, SYNONYM_GROUPS } = require('../../src/services/jobfinder/matcher');
const learning = require('../../src/services/jobfinder/learning');
const dates = require('../../src/lib/dates');

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  -> ' + extra : ''}`); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---------- matcher (no database) ----------
function matcherTests() {
  const salaryCases = [
    ['₹28,000 a month', { min: 3.36, max: 3.36 }],
    // seen live on Indeed: yearly pay labelled "a month"
    ['₹2,00,000 - ₹4,80,000 a month', { min: 2, max: 4.8 }],
    ['₹40,000 - ₹6,00,000 a month', { min: 4.8, max: 6 }],
    ['₹1,00,000 - ₹1,25,000 a month', { min: 12, max: 15 }],
    ['₹53,500 - ₹96,300 a year', { min: 0.54, max: 0.96 }],
    ['3-6.5 Lacs PA', { min: 3, max: 6.5 }],
    ['Up to ₹28,000 a month', { min: 3.36, max: 3.36 }],
    ['₹13,000 - ₹30,000 a month', { min: 1.56, max: 3.6 }],
    ['12 LPA', { min: 12, max: 12 }],
    ['45k per month', { min: 5.4, max: 5.4 }],
    ['₹45K - ₹60K a month', { min: 5.4, max: 7.2 }],
    ['₹3,00,000 - ₹5,00,000 per annum', { min: 3, max: 5 }],
  ];
  for (const [text, expected] of salaryCases) ok(`salary "${text}" is ${expected.min}-${expected.max} LPA`, same(salaryLpa(text), expected), JSON.stringify(salaryLpa(text)));
  ok('salary that cannot be read is null', salaryLpa('Not disclosed') === null && salaryLpa('') === null && salaryLpa('2-5 yrs') === null);

  const levels = [['QA Intern', 'intern'], ['Graduate Trainee', 'intern'], ['Fresher QA', 'junior'], ['Jr. Tester', 'junior'], ['Associate QA Engineer', 'junior'],
    ['Senior QA Engineer', 'senior'], ['Sr. Tester', 'senior'], ['Software Engineer II', 'senior'], ['QA Lead', 'lead'], ['Test Manager', 'lead'], ['Solution Architect', 'lead'], ['QA Engineer', null]];
  ok('seniority read from title words', levels.every(([title, level]) => seniorityOf({ title }) === level), levels.filter(([title, level]) => seniorityOf({ title }) !== level).map(([t]) => t).join(', '));
  ok('seniority from the Naukri experience range when the title says nothing', seniorityOf({ title: 'Automation Tester', experience: '2-5 yrs' }) === 'mid' && seniorityOf({ title: 'Tester', experience: '0-1 yrs' }) === 'junior' && seniorityOf({ title: 'Tester', experience: '10-15 yrs' }) === 'lead');

  const base = { company: 'X', location: 'Mumbai', tags: [] };
  const profile = { keywords: ['qa'], cities: ['mumbai'], exclude: [], experienceYears: null };
  const viaSynonym = scoreJob({ ...base, title: 'Software Test Engineer' }, profile);
  ok('synonym: "qa" matches a "Test Engineer" title, reason explains it', viaSynonym.matched.includes('qa') && viaSynonym.score === 70 && viaSynonym.reasons.includes('Matches: test engineer (≈ qa)'), JSON.stringify(viaSynonym.reasons));
  ok('synonym: "automation" matches "Selenium Developer"', scoreJob({ ...base, title: 'Selenium Developer' }, { ...profile, keywords: ['automation'] }).matched.includes('automation'));
  ok('synonym: whole words only ("node" does not match "Nodejs")', !scoreJob({ ...base, title: 'Nodejs Programmer' }, { ...profile, keywords: ['backend'] }).matched.length);
  const both = scoreJob({ ...base, title: 'QA Engineer' }, { ...profile, keywords: ['qa', 'tester'] });
  ok('synonym: one title word is not counted for two keywords', both.score === 70 && same(both.matched, ['qa']), `${both.score} ${both.matched}`);
  ok('Indeed "Easily apply" tag counts as easy apply', scoreJob({ ...base, title: 'QA Engineer', tags: ['Easily apply'] }, profile).reasons.includes('Easy apply'));
  ok('synonym groups kept in one constant', SYNONYM_GROUPS.length === 7 && SYNONYM_GROUPS[0].includes('sdet'));

  const fresher = { ...profile, experienceYears: 0 };
  const neutral = scoreJob({ ...base, title: 'QA Engineer' }, fresher).score;
  ok('seniority: 0-1 years -> junior job +8', scoreJob({ ...base, title: 'Junior QA Engineer' }, fresher).score === neutral + 8);
  const senior = scoreJob({ ...base, title: 'Senior QA Engineer' }, fresher);
  ok('seniority: 0-1 years -> senior job -15 with a reason', senior.score === neutral - 15 && senior.reasons.some((r) => /Too senior/.test(r)) && senior.seniority === 'senior');
  const mid = { ...profile, experienceYears: 3 };
  ok('seniority: 2-5 years -> lead job -10', scoreJob({ ...base, title: 'QA Lead' }, mid).score === scoreJob({ ...base, title: 'QA Engineer' }, mid).score - 10);
  const expert = { ...profile, experienceYears: 8 };
  ok('seniority: 6+ years -> senior +8, intern -15', scoreJob({ ...base, title: 'Senior QA Engineer' }, expert).score === 78 && scoreJob({ ...base, title: 'QA Intern' }, expert).score === 55);

  // learning
  const applied = (title, company, from = 'new') => ({ post: { title, company, status: from }, status: 'applied' });
  const learned = learning.addToLearning(null, [applied('QA Automation Engineer', 'Acme Testing Pvt Ltd'), applied('QA Analyst', 'Acme Testing')]);
  ok('learning: applied titles and companies counted', same(learned.tokens.qa, [2, 0]) && same(learned.companies['acme testing'], [2, 0]));
  ok('learning: applied -> interview is not counted again', learning.addToLearning(learned, [{ post: { title: 'QA', company: 'Z', status: 'applied' }, status: 'interview' }]) === null);
  const liked = scoreJob({ ...base, title: 'QA Engineer', company: 'Acme Testing' }, { ...profile, learning: learned });
  ok('learning: up to +10 for jobs like the ones applied to, with a reason', liked.score === 77 && liked.reasons.includes('You applied to similar jobs'), `${liked.score}`);
  const ignored = learning.addToLearning(null, [1, 2, 3].map(() => ({ post: { title: 'Voice Process Executive', company: 'Call Co', status: 'new' }, status: 'ignored' })));
  const disliked = scoreJob({ ...base, title: 'Process Executive QA', company: 'Call Co' }, { ...profile, learning: ignored });
  ok('learning: up to -10 for jobs repeatedly ignored, with a reason', disliked.score === 70 - 10 && disliked.reasons.includes('You often ignore similar jobs'), `${disliked.score}`);
  const many = learning.addToLearning(null, Array.from({ length: 150 }, (_, i) => applied(`role${i} skill${i}`, `company ${i}`)));
  ok('learning: counters capped (200 words, 200 companies)', Object.keys(many.tokens).length === 200 && Object.keys(many.companies).length === 150);
  ok('learning: when the counters are full a new word still gets in (oldest unused ones leave)', 'skill149' in many.tokens && !('role0' in many.tokens));
  const strongOld = { tokens: Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`old${i}`, [15, 0]])), companies: {} };
  const withNew = learning.addToLearning(strongOld, [applied('Freshword', 'New Co')]);
  ok('learning: a new preference enters full counters even against high old counts', same(withNew.tokens.freshword, [1, 0]) && Object.keys(withNew.tokens).length === 200 && !('old0' in withNew.tokens));
  const capped = learning.addToLearning(null, Array.from({ length: 30 }, () => applied('Cappedword', 'Cap Co')));
  ok('learning: one counter never goes above 20', same(capped.tokens.cappedword, [learning.MAX_COUNT, 0]) && learning.MAX_COUNT === 20);
  const once = learning.addToLearning(null, [{ post: { title: 'Toggle Tester', company: 'T Co', status: 'new', learnedAs: ['applied'] }, status: 'applied' }]);
  ok('learning: a post already counted as applied is not counted again (applied -> new -> applied)', once === null);
  const flip = learning.addToLearning(null, [{ post: { title: 'Flip Tester', company: 'F Co', status: 'new', learnedAs: ['applied'] }, status: 'ignored' }]);
  ok('learning: the same post can still count once as ignored', !!flip && same(flip.tokens.flip, [0, 1]));

  // scam words: real job titles with "investment" are not flagged
  const scamOf = (title) => scoreJob({ ...base, title }, profile).scam;
  ok('scam: "Investment Banking QA Analyst" is a real job, not flagged', !scamOf('Investment Banking QA Analyst') && !scamOf('Investment Operations Tester'));
  ok('scam: money asked from the applicant is flagged', !!scamOf('QA Tester - investment required') && !!scamOf('Tester job invest ₹5000') && !!scamOf('Data tester, pay deposit to join') && !!scamOf('Security deposit required'));

  // HR emails in text: long input is cut before the search (no slow pattern on huge cards)
  const { emailsInText } = require('../../src/lib/hrEmail');
  const huge = `hr@acmetest.example ${'a.'.repeat(200000)}`;
  const timer = Date.now();
  const found = emailsInText(huge);
  ok('emailsInText: huge text searched quickly, address at the start still found', Date.now() - timer < 500 && found[0] === 'hr@acmetest.example', `${Date.now() - timer} ms`);
  ok('emailsInText: an address after the first 5000 characters is ignored', emailsInText(`${'x '.repeat(3000)} hr@late.example`).length === 0);
}

// ---------- service + HTTP ----------
const sentMessages = [];
wa.isConnected = () => true;
wa.getStatus = () => ({ me: { id: 'me@s.whatsapp.net' } });
wa.sendTo = async (uid, to, text) => { sentMessages.push({ uid, to, text }); return { ok: true }; };

const card = (href, title, company, location) => `<table><tr><td><a href="${href}">${title}</a><div>${company}</div><div>${location}</div></td></tr></table>`;

(async () => {
  matcherTests();

  await db.init();
  const alerts = require('../fixtures/alerts.json').map((a, i) => ({ ...a, messageId: `<p3-${i}@test>`, date: new Date() }));
  const extraAlerts = [];
  const daysAsked = [];
  let scanFails = false;
  mailbox.scan = async (account, { skipIds, days }) => {
    daysAsked.push(days);
    if (scanFails) throw new Error('Gmail is not reachable.');
    return { alerts: [...alerts, ...extraAlerts].filter((a) => !skipIds.has(a.messageId)), replies: [], hrSenders: [] };
  };

  const jobfinder = require('../../src/services/jobfinder');
  const auth = require('../../src/auth');
  const { createApp } = require('../../src/app');
  const server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const BASE = `http://127.0.0.1:${server.address().port}/api/jobfinder`;
  const call = async (path, { method = 'GET', token, body } = {}) => {
    const headers = { Authorization: `Bearer ${token}` };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    let data = null; try { data = await response.json(); } catch { /* empty */ }
    return { status: response.status, data };
  };
  const mongo = await MongoClient.connect(process.env.MONGODB_URI);
  const posts = mongo.db(process.env.MONGODB_DB || 'email_scheduler').collection('job_posts');

  const user = await auth.register({ name: 'Phase Three', email: 'phase3@example.com', password: 'Str0ng@Pass' });
  const other = await auth.register({ name: 'Other Person', email: 'other3@example.com', password: 'Str0ng@Pass' });
  const T = auth.makeToken(user);
  const O = auth.makeToken(other);

  // settings
  const defaults = (await call('/settings', { token: T })).data;
  ok('settings: instantAlert off and threshold 85 by default', defaults.instantAlert === false && defaults.instantThreshold === 85);
  const form = { enabled: true, gmail: 'phase3@gmail.com', password: 'abcd efgh ijkl mnop', keywords: 'qa, tester, automation', cities: 'mumbai', experienceYears: 3, reportVia: 'whatsapp', reportTime: '00:00' };
  const badThreshold = await call('/settings', { method: 'PUT', token: T, body: { ...form, instantAlert: true, instantThreshold: 50 } });
  ok('settings: threshold below 60 refused', badThreshold.status === 400 && /60 to 100/.test(badThreshold.data.error));
  const savedSettings = await call('/settings', { method: 'PUT', token: T, body: { ...form, instantAlert: true, instantThreshold: 75 } });
  ok('settings: instant alert saved', savedSettings.status === 200 && savedSettings.data.instantAlert === true && savedSettings.data.instantThreshold === 75, JSON.stringify(savedSettings.data));

  // check: grouping + instant alert
  const first = await jobfinder.check(user.id);
  ok('check: same job from two portals saved once', first.jobs === 7 && first.added === 7, JSON.stringify(first));
  const acme = await posts.findOne({ userId: user.id, portal: 'indeed', title: 'QA Engineer' });
  ok('grouping: the other portal is listed in alsoOn', acme && acme.groupKey === 'qa engineer|acme testing|mumbai' && same(acme.alsoOn, [{ portal: 'linkedin', url: 'https://www.linkedin.com/jobs/view/1002/' }]), JSON.stringify(acme && acme.alsoOn));
  ok('salary and seniority stored on posts', same(acme.salaryLpa, { min: 3.6, max: 5.4 }) && (await posts.findOne({ userId: user.id, portal: 'naukri', title: 'Automation Tester' })).seniority === 'mid');
  const alert = sentMessages.filter((m) => m.uid === user.id);
  ok('instant alert: ONE message with the new posts at or above the threshold', alert.length === 1 && /QA Engineer – Acme Testing Pvt Ltd \(80%\)/.test(alert[0].text) && /Automation Tester/.test(alert[0].text) && !/QA Analyst/.test(alert[0].text) && /indeed\.com\/viewjob/.test(alert[0].text), alert[0] ? '' : 'no message');
  extraAlerts.push({ from: 'alerts@shine.com', messageId: '<p3-shine@test>', date: new Date(), html: card('https://www.shine.com/jobs/qa-engineer/acme/123', 'QA Engineer', 'Acme Testing Pvt. Ltd.', 'Mumbai') });
  const second = await jobfinder.check(user.id);
  const acmeAfter = await posts.findOne({ id: acme.id });
  ok('grouping: same job from a third portal in a later check is appended, not added', second.added === 0 && acmeAfter.alsoOn.length === 2 && acmeAfter.alsoOn[1].portal === 'shine', JSON.stringify(second));
  ok('instant alert: nothing sent when no new strong posts', sentMessages.filter((m) => m.uid === user.id).length === 1);

  // grouping rules: city in the key, no company = no group, same portal + other id = its own post
  const { groupKeyOf, toPosts, mergeWithSaved } = jobfinder;
  ok('grouping: key has title, company and city', groupKeyOf({ title: 'QA Engineer', company: 'Acme Testing Pvt Ltd', location: 'Mumbai, Maharashtra' }) === 'qa engineer|acme testing|mumbai');
  ok('grouping: no company name -> never grouped', groupKeyOf({ title: 'QA Engineer', company: '', location: 'Mumbai' }) === null);
  const shineCards = card('https://www.shine.com/jobs/qa-engineer/acme/201', 'QA Engineer', 'Acme Testing', 'Mumbai')
    + card('https://www.shine.com/jobs/qa-engineer/acme/202', 'QA Engineer', 'Acme Testing', 'Mumbai')
    + card('https://www.shine.com/jobs/qa-engineer/acme/203', 'QA Engineer', 'Acme Testing', 'Pune');
  const grouped = toPosts('group-user', [{ from: 'alerts@shine.com', date: new Date(), html: shineCards }], { keywords: ['qa'] });
  ok('grouping: two listings on the same portal (different ids) are both kept', grouped.length === 3, `${grouped.length}`);
  ok('grouping: same title + company in another city is another group', new Set(grouped.map((p) => p.groupKey)).size === 2);
  const savedOnShine = await mergeWithSaved(user.id, toPosts(user.id, [{ from: 'alerts@shine.com', date: new Date(), html: card('https://www.shine.com/jobs/qa-engineer/acme/299', 'QA Engineer', 'Acme Testing', 'Mumbai') }], { keywords: ['qa'] }));
  ok('grouping: a saved post whose alsoOn already has this portal does not swallow a different listing of it', savedOnShine.length === 1, `${savedOnShine.length}`);

  // Gmail look-back: from the last SUCCESSFUL check (lastOkAt) plus a day, 2..14 days (5 days ago -> 7)
  ok('check: lastOkAt saved on success', !!jobfinder.settingsOf(user.id).lastOkAt);
  await db.put(db.C.JOB_FINDER, { ...jobfinder.settingsOf(user.id), lastOkAt: new Date(Date.now() - 5 * 86400e3).toISOString() });
  scanFails = true;
  await jobfinder.check(user.id).catch(() => null);
  scanFails = false;
  const afterFail = jobfinder.settingsOf(user.id);
  ok('check: a failed check keeps lastOkAt and reads back to it next time', daysAsked[daysAsked.length - 1] === 7 && Date.now() - Date.parse(afterFail.lastOkAt) > 4 * 86400e3 && !!afterFail.lastError, daysAsked.join());
  await jobfinder.check(user.id);
  ok('check: after a success the look-back is short again', daysAsked[daysAsked.length - 1] === 7 && jobfinder.settingsOf(user.id).lastError === null && Date.now() - Date.parse(jobfinder.settingsOf(user.id).lastOkAt) < 60e3);
  await db.put(db.C.JOB_FINDER, { ...jobfinder.settingsOf(user.id), lastOkAt: new Date(Date.now() - 40 * 86400e3).toISOString() });
  await jobfinder.check(user.id);
  ok('check: look-back capped at 14 days', daysAsked[daysAsked.length - 1] === 14, daysAsked.join());
  await jobfinder.check(user.id);
  ok('check: look-back at least 2 days', daysAsked[daysAsked.length - 1] === 2, daysAsked.join());

  // list: sort, salary filter, top view, seen / isNew
  const bySalary = (await call('/posts?sort=salary&status=any', { token: T })).data.items;
  const salaries = bySalary.map((p) => (p.salaryLpa ? p.salaryLpa.max : null));
  ok('sort=salary: highest salary first, unknown salaries last', salaries[0] === 8 && salaries[1] === 5.4 && salaries.slice(2).every((s) => s === null), JSON.stringify(salaries));
  const minSalary = (await call('/posts?minSalaryLpa=6&status=any', { token: T })).data;
  ok('minSalaryLpa: only posts paying at least that, unknown salaries left out', minSalary.total === 1 && minSalary.items[0].salaryLpa.max === 8);
  ok('without minSalaryLpa posts with unknown salary are listed', (await call('/posts?status=any', { token: T })).data.total === 7);
  const oldest = await posts.findOne({ userId: user.id, portal: 'foundit' });
  await posts.updateOne({ id: oldest.id }, { $set: { receivedAt: new Date(Date.now() - 5 * 3600e3) } });
  const newest = (await call('/posts?sort=newest&status=any&pageSize=50', { token: T })).data.items;
  ok('sort=newest: most recently received first', newest[newest.length - 1].id === oldest.id && newest.every((p, i) => i === 0 || newest[i - 1].receivedAt >= p.receivedAt));
  const listed = (await call('/posts', { token: T })).data;
  const item = listed.items[0];
  ok('list items carry the new fields', listed.lastSeenAt === null && ['salaryLpa', 'seniority', 'alsoOn', 'notes', 'interviewAt', 'followUpAt', 'statusAt', 'isNew'].every((k) => k in item) && !('userId' in item) && !('groupKey' in item), Object.keys(item).join());
  ok('before the first visit every post is new', listed.items.every((p) => p.isNew === true));
  const top = (await call('/posts?view=top', { token: T })).data.items;
  ok('view=top: new, not excluded, score >= 60, best first, max 10', top.length >= 2 && top.length <= 10 && top.every((p) => p.status === 'new' && !p.excluded && p.score >= 60) && top.every((p, i) => i === 0 || top[i - 1].score >= p.score), top.map((p) => p.score).join());
  await posts.updateMany({ userId: user.id }, { $set: { receivedAt: new Date(Date.now() - 48 * 3600e3) } });
  const topOlder = (await call('/posts?view=top', { token: T })).data.items;
  ok('view=top: falls back to 72 hours when the last 24 hours have fewer than 3', topOlder.length === top.length, `${topOlder.length}`);
  await posts.updateMany({ userId: user.id }, { $set: { receivedAt: new Date(Date.now() - 100 * 3600e3) } });
  ok('view=top: older posts are not top picks', (await call('/posts?view=top', { token: T })).data.items.length === 0);
  const seen = await call('/seen', { method: 'POST', token: T });
  ok('POST /seen returns the time', seen.status === 200 && Math.abs(Date.parse(seen.data.lastSeenAt) - Date.now()) < 5000);
  await posts.updateOne({ id: acme.id }, { $set: { createdAt: new Date(Date.now() + 60e3) } });
  const afterSeen = (await call('/posts?status=any&pageSize=50', { token: T })).data;
  ok('isNew: only posts saved after the last visit (even with an older alert date)', afterSeen.lastSeenAt === seen.data.lastSeenAt && afterSeen.items.filter((p) => p.isNew).map((p) => p.id).join() === acme.id);

  const pastEnd = (await call('/posts?status=any&pageSize=5&page=99', { token: T })).data;
  ok('a page past the end shows the last page', pastEnd.page === pastEnd.pages && pastEnd.items.length > 0, `${pastEnd.page}/${pastEnd.pages} ${pastEnd.items.length}`);

  // bulk status change
  const all = afterSeen.items;
  const ids = all.map((p) => p.id);
  const foreign = await call('/posts', { method: 'PATCH', token: O, body: { ids, status: 'ignored' } });
  ok("bulk: another user's ids change nothing", foreign.status === 200 && foreign.data.updated === 0 && (await posts.countDocuments({ userId: user.id, status: 'ignored' })) === 0);
  ok('bulk: more than 100 ids refused', (await call('/posts', { method: 'PATCH', token: T, body: { ids: Array.from({ length: 101 }, (_, i) => i.toString(16).padStart(24, '0')), status: 'ignored' } })).status === 400);
  ok('bulk: unknown status refused', (await call('/posts', { method: 'PATCH', token: T, body: { ids, status: 'deleted' } })).status === 400);
  ok('bulk: bad id refused', (await call('/posts', { method: 'PATCH', token: T, body: { ids: [{ $ne: 1 }], status: 'ignored' } })).status === 400);
  const voice = all.find((p) => /Voice/.test(p.title));
  const scam = all.find((p) => /Data Entry/.test(p.title));
  const bulkIgnore = await call('/posts', { method: 'PATCH', token: T, body: { ids: [voice.id, scam.id], status: 'ignored' } });
  ok('bulk: own posts ignored in one call', bulkIgnore.data.updated === 2 && (await posts.countDocuments({ userId: user.id, status: 'ignored' })) === 2);
  const tester = all.find((p) => p.title === 'Automation Tester');
  const analyst = all.find((p) => p.title === 'QA Analyst');
  const bulkApply = await call('/posts', { method: 'PATCH', token: T, body: { ids: [tester.id, analyst.id], status: 'applied' } });
  const appliedDocs = await posts.find({ id: { $in: [tester.id, analyst.id] } }).toArray();
  ok('bulk applied: follow-up set 7 days later and appliedAt kept', bulkApply.data.updated === 2 && appliedDocs.every((d) => d.followUpAt instanceof Date && Math.abs(d.followUpAt - Date.now() - 7 * 86400e3) < 60e3 && d.appliedAt instanceof Date));
  const toInterview = await call(`/posts/${tester.id}`, { method: 'PATCH', token: T, body: { status: 'interview' } });
  const bulkOverTracker = await call('/posts', { method: 'PATCH', token: T, body: { ids: [tester.id], status: 'ignored' } });
  ok('bulk: tracker stages (interview) are never changed', toInterview.status === 200 && bulkOverTracker.data.updated === 0 && (await posts.findOne({ id: tester.id })).status === 'interview');
  await posts.updateOne({ id: tester.id }, { $set: { status: 'applied' } });
  const learned = jobfinder.settingsOf(user.id).learning;
  ok('bulk: learning counters fed (applied and ignored words)', learned && same(learned.tokens.tester, [1, 0]) && same(learned.tokens.voice, [0, 1]) && same(learned.companies['gamma tech'], [1, 0]), JSON.stringify(learned && learned.tokens));
  ok('learning counters are not in public settings', !('learning' in (await call('/settings', { token: T })).data));

  // single post changes
  const qaBeta = all.find((p) => p.title === 'Software Test Engineer');
  const tooLong = await call(`/posts/${qaBeta.id}`, { method: 'PATCH', token: T, body: { notes: 'x'.repeat(2001) } });
  ok('notes over 2000 characters refused', tooLong.status === 400 && tooLong.data.field === 'notes');
  const badDate = await call(`/posts/${qaBeta.id}`, { method: 'PATCH', token: T, body: { interviewAt: 'next tuesday' } });
  ok('invalid interview date refused', badDate.status === 400 && badDate.data.field === 'interviewAt');
  ok('empty change refused', (await call(`/posts/${qaBeta.id}`, { method: 'PATCH', token: T, body: {} })).status === 400);
  ok("another user's post: 404", (await call(`/posts/${qaBeta.id}`, { method: 'PATCH', token: O, body: { notes: 'x' } })).status === 404);
  const noted = await call(`/posts/${qaBeta.id}`, { method: 'PATCH', token: T, body: { notes: '$where: call HR on Monday' } });
  ok('notes saved as plain text, updated post returned', noted.status === 200 && noted.data.notes === '$where: call HR on Monday' && noted.data.id === qaBeta.id && !('userId' in noted.data) && 'isNew' in noted.data);
  const myFollowUp = new Date(Date.now() + 3 * 86400e3).toISOString();
  await call(`/posts/${qaBeta.id}`, { method: 'PATCH', token: T, body: { followUpAt: myFollowUp } });
  const appliedOne = await call(`/posts/${qaBeta.id}`, { method: 'PATCH', token: T, body: { status: 'applied' } });
  ok('applied keeps a follow-up date the user already set', appliedOne.data.status === 'applied' && appliedOne.data.followUpAt === myFollowUp && !!appliedOne.data.statusAt);
  const acmeApplied = await call(`/posts/${acme.id}`, { method: 'PATCH', token: T, body: { status: 'applied' } });
  ok('applied without a follow-up date gets one 7 days later', Math.abs(Date.parse(acmeApplied.data.followUpAt) - Date.now() - 7 * 86400e3) < 60e3);
  const tomorrowKey = dates.addDays(dates.todayKey(), 1);
  const interviewAt = new Date(dates.dayStart(tomorrowKey).getTime() + 10.5 * 3600e3).toISOString();
  const interview = await call(`/posts/${acme.id}`, { method: 'PATCH', token: T, body: { status: 'interview', interviewAt } });
  ok('interview status and time saved', interview.data.status === 'interview' && interview.data.interviewAt === interviewAt);
  ok('clearing a date with null', (await call(`/posts/${qaBeta.id}`, { method: 'PATCH', token: T, body: { followUpAt: null } })).data.followUpAt === null);
  await call(`/posts/${qaBeta.id}`, { method: 'PATCH', token: T, body: { status: 'replied' } });
  await call(`/posts/${analyst.id}`, { method: 'PATCH', token: T, body: { status: 'rejected' } });

  // tracker
  const board = (await call('/tracker', { token: T })).data;
  ok('tracker: five columns with counts', same(Object.keys(board.columns), ['applied', 'replied', 'interview', 'offer', 'rejected']) && same(board.counts, { applied: 1, replied: 1, interview: 1, offer: 0, rejected: 1 }), JSON.stringify(board.counts));
  ok('tracker: items in the right column, public shape', board.columns.interview[0].id === acme.id && board.columns.applied[0].id === tester.id && !('userId' in board.columns.applied[0]));
  ok('tracker: only the fields the board needs are read', !('reasons' in board.columns.applied[0]) && !('tags' in board.columns.applied[0]) && 'title' in board.columns.applied[0]);
  ok("tracker: another user's board is empty", Object.values((await call('/tracker', { token: O })).data.counts).every((n) => n === 0));

  // stats
  const stats = (await call('/stats?days=30', { token: T })).data;
  const today = dates.todayKey();
  const todayRow = stats.perDay.find((d) => d.date === today);
  ok('stats: one row per day, today counted', stats.days === 30 && stats.perDay.length === 30 && stats.perDay[29].date === today && todayRow.found === 7 && todayRow.applied === 4, JSON.stringify(todayRow));
  ok('stats: totals and reply rate', stats.applied === 4 && stats.replied === 2 && stats.interviews === 1 && stats.offers === 0 && stats.replyRate === 0.5, JSON.stringify({ a: stats.applied, r: stats.replied, i: stats.interviews, rate: stats.replyRate }));
  const indeedRow = stats.byPortal.find((p) => p.portal === 'indeed');
  ok('stats: per portal', indeedRow && indeedRow.found === 3 && indeedRow.applied === 1 && indeedRow.replied === 1, JSON.stringify(stats.byPortal));
  ok('stats: keywords of applied jobs', stats.topKeywords.length && stats.topKeywords[0].keyword === 'qa' && stats.topKeywords[0].applied === 3, JSON.stringify(stats.topKeywords));
  ok('stats: days limited to 7-90', (await call('/stats?days=3', { token: T })).data.perDay.length === 7 && (await call('/stats?days=500', { token: T })).data.days === 90);

  // reminders (interview tomorrow + follow-up due), once per day
  await posts.updateOne({ id: tester.id }, { $set: { followUpAt: new Date(Date.now() - 3600e3) } });
  sentMessages.length = 0;
  await jobfinder.sendDueReminders();
  const reminder = sentMessages.filter((m) => m.uid === user.id);
  ok('reminders: one message with tomorrow\'s interview and the due follow-up', reminder.length === 1 && /Interviews tomorrow:\n• QA Engineer – Acme Testing Pvt Ltd at 10:30/.test(reminder[0].text) && /Follow-ups due:\n• Automation Tester – Gamma Tech/.test(reminder[0].text) && /Tip:/.test(reminder[0].text), reminder[0] ? '' : 'no message');
  ok('reminders: users with nothing due get no message', !sentMessages.some((m) => m.uid === other.id));
  await jobfinder.sendDueReminders();
  ok('reminders: sent only once per day', sentMessages.filter((m) => m.uid === user.id).length === 1 && jobfinder.settingsOf(user.id).lastReminderDay === today);
  const remindedPost = await posts.findOne({ id: tester.id });
  ok('reminders: a reminded follow-up moves 3 days ahead (not sent every day)', Math.abs(remindedPost.followUpAt - Date.now() - 3 * 86400e3) < 60e3);
  await posts.updateOne({ id: tester.id }, { $set: { followUpAt: new Date(Date.now() - 3600e3) } });
  await db.put(db.C.JOB_FINDER, { ...jobfinder.settingsOf(user.id), lastReminderDay: null, lastError: null });
  wa.isConnected = () => false;
  sentMessages.length = 0;
  await jobfinder.sendDueReminders();
  wa.isConnected = () => true;
  const failedReminder = jobfinder.settingsOf(user.id);
  ok('reminders: when sending fails the day is not marked done and the error is saved', failedReminder.lastReminderDay !== today && /reminders not sent/.test(failedReminder.lastError || '') && sentMessages.length === 0);
  ok('reminders: a failed reminder does not move the follow-up', (await posts.findOne({ id: tester.id })).followUpAt < new Date());
  await jobfinder.sendDueReminders();
  ok('reminders: retried at the next loop once sending works', sentMessages.filter((m) => m.uid === user.id).length === 1 && jobfinder.settingsOf(user.id).lastReminderDay === today);

  // one-time upgrade of posts saved before Phase 3
  const legacy = await auth.register({ name: 'Legacy User', email: 'legacy3@example.com', password: 'Str0ng@Pass' });
  await db.put(db.C.JOB_FINDER, { ...jobfinder.settingsOf(legacy.id), keywords: ['qa'], cities: ['pune'] });
  const oldPost = (n, title, salary) => ({ id: `0000000000000000000000a${n}`, userId: legacy.id, portal: 'indeed', externalId: `old${n}`, title, company: 'Old Co', location: 'Pune', salary, tags: [], url: `https://in.indeed.com/viewjob?jk=old${n}`, status: 'new', score: 1, matched: [], reasons: [], receivedAt: new Date(), createdAt: new Date() });
  await posts.insertMany([oldPost(1, 'QA Engineer', '₹28,000 a month'), oldPost(2, 'Senior QA Engineer', '')]);
  const upgrade = await jobfinder.upgradeOldPosts({ pauseMs: 0 });
  const upgraded = await posts.find({ userId: legacy.id }).sort({ id: 1 }).toArray();
  ok('upgrade: only users with old posts are rescored', upgrade.users === 1 && upgrade.posts === 2, JSON.stringify(upgrade));
  ok('upgrade: old posts get score, salary, seniority and group key', upgraded[0].score === 70 && same(upgraded[0].salaryLpa, { min: 3.36, max: 3.36 }) && upgraded[1].seniority === 'senior' && upgraded[0].groupKey === 'qa engineer|old co|pune');
  ok('upgrade: unknown seniority stored as null so it is not upgraded again', upgraded[0].seniority === null && Object.prototype.hasOwnProperty.call(upgraded[0], 'seniority'));
  ok('upgrade: a second start finds nothing to do', same(await jobfinder.upgradeOldPosts({ pauseMs: 0 }), { users: 0, posts: 0 }));

  // learning: toggling applied -> new -> applied counts the post once
  const mech = all.find((p) => p.title === 'Mechanical Engineer');
  const mechBefore = (jobfinder.settingsOf(user.id).learning.tokens || {}).mechanical || [0, 0];
  for (const status of ['applied', 'new', 'applied']) await call(`/posts/${mech.id}`, { method: 'PATCH', token: T, body: { status } });
  await call('/posts', { method: 'PATCH', token: T, body: { ids: [mech.id], status: 'new' } });
  await call('/posts', { method: 'PATCH', token: T, body: { ids: [mech.id], status: 'applied' } });
  const mechAfter = jobfinder.settingsOf(user.id).learning.tokens.mechanical;
  ok('learning: a post toggled applied/new/applied is counted once', mechAfter[0] === mechBefore[0] + 1, JSON.stringify([mechBefore, mechAfter]));
  ok('learning: the post remembers it was counted (learnedAs), not shown in the app', same((await posts.findOne({ id: mech.id })).learnedAs, ['applied']) && !('learnedAs' in (await call(`/posts/${mech.id}`, { method: 'PATCH', token: T, body: { notes: 'x' } })).data));

  // rescore keeps the new fields
  await db.put(db.C.JOB_FINDER, { ...jobfinder.settingsOf(user.id), keywords: ['mechanical'], experienceYears: 0 });
  await posts.updateMany({ userId: user.id }, { $unset: { salaryLpa: '', seniority: '' } });
  await jobfinder.rescore(user.id);
  const rescored = await posts.findOne({ id: acme.id });
  ok('rescore refreshes salary, seniority and group key', same(rescored.salaryLpa, { min: 3.6, max: 5.4 }) && 'seniority' in rescored && rescored.groupKey === 'qa engineer|acme testing|mumbai');

  // saving settings (which can rescore everything) is rate limited
  let limited = 0;
  for (let i = 0; i < 12; i += 1) if ((await call('/settings', { method: 'PUT', token: T, body: { gmail: 'not-gmail@x.com' } })).status === 429) limited += 1;
  ok('settings: saving is limited to 10 a minute', limited >= 2, `${limited} limited`);

  server.close();
  await mongo.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((error) => { console.error(error); console.log(`\n${pass} passed, ${fail + 1} failed`); process.exit(1); });
