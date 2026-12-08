// Job finder service end to end on the test database, with Gmail replaced by the synthetic alert samples.
const db = require('../../src/db');
const mailbox = require('../../src/services/jobfinder/mailbox');

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  -> ' + extra : ''}`); };

(async () => {
  await db.init();
  const alerts = require('../fixtures/alerts.json').map((a, i) => ({ ...a, messageId: `<sample-${i}@test>`, date: new Date() }));
  let scans = 0;
  const hrDaysAsked = [];
  const moreReplies = [];
  mailbox.scan = async (account, { skipIds, hrDays }) => {
    scans += 1;
    hrDaysAsked.push(hrDays);
    return {
      alerts: alerts.filter((a) => !skipIds.has(a.messageId)),
      replies: [{ messageId: '<reply-1@hr.test>', jobId: 'job-test-1', index: 0, subject: 'Re: Application for QA Engineer', from: 'HR <hr@company.test>', date: new Date() }, ...moreReplies],
      hrSenders: [
        { email: 'recruiter@acmetesting.com', name: 'Asha', domain: 'acmetesting.com' },
        { email: 'someone@gmail.com', name: 'Friend', domain: 'gmail.com' },
        { email: 'talent@unrelated.example', name: 'X', domain: 'unrelated.example' },
      ],
    };
  };
  const jobfinder = require('../../src/services/jobfinder');
  const auth = require('../../src/auth');
  const user = await auth.register({ name: 'Test User', email: 'test.user@example.com', password: 'Str0ng@Pass' });
  await db.put(db.C.JOBS, { id: 'job-test-1', userId: user.id, subject: 'Application for QA Engineer', to: ['hr@company.test'], cc: [], bcc: [], status: 'sent', channel: 'email', sentAt: new Date().toISOString(), done: 1 });

  // settings validation
  const base = jobfinder.settingsOf(user.id);
  const bad = (input) => { try { jobfinder.cleanSettings(input, base); return ''; } catch (e) { return e.message; } };
  ok('rejects a non-Gmail address', /Gmail address/.test(bad({ gmail: 'x@yahoo.com' })));
  ok('rejects a normal password', /16 letters/.test(bad({ gmail: 'a@gmail.com', password: 'mypassword1' })));
  ok('cannot turn on without keywords', /keyword/.test(bad({ enabled: true, gmail: 'a@gmail.com', password: 'abcd efgh ijkl mnop' })));
  const saved = jobfinder.cleanSettings({ enabled: true, gmail: 'A@Gmail.com', password: 'abcd efgh ijkl mnop', keywords: 'qa, tester, Automation', cities: 'Mumbai, Pune', exclude: 'voice', experienceYears: 3, reportTime: '09:30', reportVia: 'email' }, base);
  ok('lists cleaned and lower-cased', saved.gmail === 'a@gmail.com' && saved.keywords.join() === 'qa,tester,automation' && saved.cities.join() === 'mumbai,pune');
  ok('App Password stored encrypted', saved.passEnc && !saved.passEnc.includes('abcd') && auth.decrypt(saved.passEnc) === 'abcdefghijklmnop');
  await db.put(db.C.JOB_FINDER, saved);
  const pub = jobfinder.publicSettings(user.id);
  ok('public settings never include the password', !JSON.stringify(pub).includes(saved.passEnc) && pub.hasPassword === true);
  ok('empty password field keeps the saved one', jobfinder.cleanSettings({ ...pub, password: '' }, jobfinder.settingsOf(user.id)).passEnc === saved.passEnc);

  // checks
  const first = await jobfinder.check(user.id);
  ok('first check: 8 jobs read, cross-portal duplicate removed -> 7 saved', first.alerts === 4 && first.jobs === 7 && first.added === 7, JSON.stringify(first));
  ok('reply to an application recorded', first.replies === 1 && db.get(db.C.JOBS, 'job-test-1').replies.length === 1);
  const hrContacts = require('../../src/services/hrContacts');
  const learned = hrContacts.list(user.id).items;
  ok('HR email from an alert saved as an "alert" contact', learned.some((c) => c.email === 'hr@acme.example' && c.source === 'alert' && c.companyKey === 'acme testing'), JSON.stringify(learned));
  ok('Gmail recruiter matched to a company by domain (acmetesting.com -> Acme Testing Pvt Ltd)', learned.some((c) => c.email === 'recruiter@acmetesting.com' && c.source === 'gmail' && c.company === 'Acme Testing Pvt Ltd'));
  ok('personal and unmatched Gmail senders are not saved', !learned.some((c) => /gmail\.com|unrelated/.test(c.email)));
  const loose = hrContacts.matchSenders([
    { email: 'hr@techmahindra.com', domain: 'techmahindra.com' }, { email: 'jobs@globallogic.com', domain: 'globallogic.com' },
    { email: 'editor@latestnews.in', domain: 'latestnews.in' },
  ], ['Tech Solutions Pvt Ltd', 'Global Services', 'Test AI']);
  ok("Gmail sender matching is strict: short or partial names never match another company's domain", loose.length === 0, JSON.stringify(loose));
  const strict = hrContacts.matchSenders([
    { email: 'hr@brightfuturegroup.com', domain: 'brightfuturegroup.com' }, { email: 'talent@zetalabs.co.in', domain: 'zetalabs.co.in' },
  ], ['Bright Future Pvt Ltd', 'Zeta Labs']);
  ok('Gmail sender matching: whole name = domain label, or 2+ long words all in the label', strict.length === 2, JSON.stringify(strict));
  ok('suggestion prefers the alert address over the Gmail one', (hrContacts.suggest(user.id, 'ACME Testing Private Limited') || {}).email === 'hr@acme.example');
  const second = await jobfinder.check(user.id);
  ok('the 180-day recruiter search runs on the first check, not again within a day', hrDaysAsked[0] === 180 && hrDaysAsked[1] === 0, hrDaysAsked.join());
  ok('second check: nothing new, reply not counted twice', second.alerts === 0 && second.added === 0 && second.replies === 0, JSON.stringify(second));

  const list = await db.findJobPosts(user.id, {});
  ok('list sorted by score, best is a QA job in Mumbai', /QA|Tester|Test/.test(list.items[0].title) && list.items[0].score >= list.items[list.items.length - 1].score, list.items[0].title);
  ok('excluded job hidden at 0', (await db.findJobPosts(user.id, { search: 'voice', status: 'any' })).items.every((p) => p.score === 0 && p.excluded));
  ok('strong-match filter', (await db.findJobPosts(user.id, { minScore: 70 })).items.every((p) => p.score >= 70));
  ok('search with regex characters is safe', Array.isArray((await db.findJobPosts(user.id, { search: '.*(' })).items));

  const target = list.items[0];
  await db.setJobPostStatus(user.id, target.id, 'applied');
  ok('mark applied', (await db.findJobPosts(user.id, { status: 'applied' })).items[0].id === target.id);
  const other = await auth.register({ name: 'Other User', email: 'other@example.com', password: 'Str0ng@Pass' });
  ok("another user cannot change someone's job", (await db.setJobPostStatus(other.id, target.id, 'ignored')) === null);

  await db.put(db.C.JOB_FINDER, { ...jobfinder.settingsOf(user.id), processedIds: [] });
  await jobfinder.check(user.id);
  ok('status kept when the same email is read again', (await db.findJobPosts(user.id, { status: 'applied' })).total === 1);

  await db.put(db.C.JOB_FINDER, { ...jobfinder.settingsOf(user.id), keywords: ['mechanical'] });
  await jobfinder.rescore(user.id);
  ok('rescore follows new keywords', /Mechanical/.test((await db.findJobPosts(user.id, { pageSize: 5 })).items[0].title));

  const stats = await db.jobPostStatsFor([user.id, other.id], new Date(Date.now() - 3600e3));
  ok('daily stats for many users in one query (hidden jobs not counted)', stats.get(user.id).found === 6 && stats.get(user.id).top.length === 3 && !stats.has(other.id), JSON.stringify(stats.get(user.id) && stats.get(user.id).found));

  await db.put(db.C.JOBS, { id: 'job-test-2', userId: user.id, jobPostId: target.id, subject: 'Application', to: ['hr@acme.example'], cc: [], bcc: [], status: 'sent', channel: 'email', sentAt: new Date().toISOString(), done: 1 });
  moreReplies.push({ messageId: '<reply-2@hr.test>', jobId: 'job-test-2', index: 0, subject: 'Re: Application', from: 'HR <hr@acme.example>', date: new Date() });
  await jobfinder.check(user.id);
  ok('a reply to an application sent from a post marks the post replied', (await db.jobPostsByIds(user.id, [target.id]))[0].status === 'replied');

  // a reply never moves a post that is further along (Interview) back to Replied
  const later = list.items[1];
  await db.setJobPostStatus(user.id, later.id, 'interview');
  await db.put(db.C.JOBS, { id: 'job-test-3', userId: user.id, jobPostId: later.id, subject: 'Application', to: ['hr@later.example'], cc: [], bcc: [], status: 'sent', channel: 'email', sentAt: new Date().toISOString(), done: 1 });
  moreReplies.push({ messageId: '<reply-3@hr.test>', jobId: 'job-test-3', index: 0, subject: 'Re: Application', from: 'HR <hr@later.example>', date: new Date() });
  const withLateReply = await jobfinder.check(user.id);
  ok('a reply keeps an Interview post in Interview', withLateReply.replies === 1 && (await db.jobPostsByIds(user.id, [later.id]))[0].status === 'interview', JSON.stringify(withLateReply));

  // Gmail-matched HR emails are not used by bulk apply (not confirmed)
  await hrContacts.rememberMany(user.id, [{ company: 'Gmailonly Corp', email: 'hr@gmailonlycorp.com', source: 'gmail' }]);
  const gmailPost = { id: 'abcdefabcdefabcdefabcdef', userId: user.id, portal: 'indeed', externalId: 'gm1', title: 'QA Engineer', company: 'Gmailonly Corp', location: 'Pune', url: 'https://in.indeed.com/viewjob?jk=gm1', score: 80, receivedAt: new Date().toISOString() };
  await db.upsertJobPosts([gmailPost]);
  const applySvc = require('../../src/services/jobfinder/apply');
  const bulkGmail = await applySvc.applyBulk(auth.getUser(user.id), { postIds: [gmailPost.id], subjectTemplate: 'Application: {title}', bodyTemplate: 'Hello' });
  ok('bulk apply skips posts whose HR email was only matched from Gmail', bulkGmail.created === 0 && /HR email not confirmed/.test((bulkGmail.skipped[0] || {}).reason || ''), JSON.stringify(bulkGmail));
  ok('the Gmail-matched email is still suggested for the single Apply popup', (hrContacts.withHrEmails(user.id, [gmailPost])[0] || {}).hrEmailSource === 'gmail');

  await jobfinder.forgetUser(user.id);
  ok('deleting an account removes its Job finder data', !db.get(db.C.JOB_FINDER, user.id) && (await db.findJobPosts(user.id, { status: 'any' })).total === 0);
  ok('deleting an account removes its HR contacts', hrContacts.list(user.id).total === 0);
  console.log(`\n${pass} passed, ${fail} failed (gmail scans: ${scans})`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
