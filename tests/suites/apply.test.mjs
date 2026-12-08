// One-click applications: saved documents, attaching them to messages, HR contacts, apply and bulk apply.
// HTTP suite (BASE_URL); job posts are seeded straight into the test database.
import { MongoClient } from 'mongodb';
import crypto from 'crypto';

const B = process.env.BASE_URL || 'http://127.0.0.1:3999';
const SMTP_VIEW = 'http://127.0.0.1:2526/messages';
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  -> ' + extra : ''}`); };
async function call(path, { method = 'GET', token, body, form } = {}) {
  const h = {};
  if (token) h.Authorization = 'Bearer ' + token;
  let payload;
  if (form) payload = form; else if (body !== undefined) { h['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const r = await fetch(B + path, { method, headers: h, body: payload });
  let data = null; try { data = await r.json(); } catch {}
  return { status: r.status, data };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STRONG = 'Str0ng@Pass';
const PDF = (text) => new Blob([`%PDF-1.4\n${text}\n%%EOF`]);
const docForm = (blob, name) => { const f = new FormData(); f.append('document', blob, name); return f; };
async function smtpMessages(to) {
  try { return await (await fetch(`${SMTP_VIEW}?to=${encodeURIComponent(to)}`)).json(); } catch { return null; }
}
// Only messages of this run count (a shared fake SMTP from npm run dev keeps older ones).
const SUITE_START = new Date(Date.now() - 1000).toISOString();
async function waitForMessage(to, tries = 20) {
  for (let i = 0; i < tries; i += 1) {
    const all = await smtpMessages(to);
    if (all === null) return null;
    const list = all.filter((message) => message.receivedAt >= SUITE_START);
    if (list.length) return list[0];
    await sleep(500);
  }
  return undefined;
}

// ---------- users with their own (fake) SMTP ----------
const register = async (name, email) => (await call('/api/register', { method: 'POST', body: { name, email, password: STRONG, invite: 'JOIN2026' } })).data;
const alice = await register('Alice Sharma', 'alice@apply.test');
const bob = await register('Bob', 'bob@apply.test');
const A = alice.token, Bt = bob.token;
for (const [token, user] of [[A, 'alice'], [Bt, 'bob']]) {
  await call('/api/settings', { method: 'PUT', token, body: { mode: 'custom', smtp: { host: '127.0.0.1', port: 2525, secure: 'starttls', user, pass: 'pw', fromEmail: `${user}@apply.test`, fromName: user } } });
}
ok('two users registered with their own SMTP', !!A && !!Bt);

// ---------- My documents ----------
ok('documents list starts empty', (await call('/api/documents', { token: A })).data.length === 0);
const txt = await call('/api/documents', { method: 'POST', token: A, form: docForm(new Blob(['hello']), 'notes.txt') });
ok('upload: only PDF/DOC/DOCX accepted', txt.status === 400 && txt.data.field === 'document', txt.data && txt.data.error);
const fakePdf = await call('/api/documents', { method: 'POST', token: A, form: docForm(new Blob(['not really a pdf']), 'fake.pdf') });
ok('upload: a file that is not a real PDF is refused', fakePdf.status === 400, fakePdf.data && fakePdf.data.error);
const big = await call('/api/documents', { method: 'POST', token: A, form: docForm(new Blob(['%PDF-1.4', Buffer.alloc(5 * 1024 * 1024 + 10)]), 'Big.pdf') });
ok('upload: larger than 5 MB refused', big.status === 400 && /5 MB/.test(big.data.error), big.data && big.data.error);
const resume = await call('/api/documents', { method: 'POST', token: A, form: docForm(PDF('resume'), 'Alice_Resume.pdf') });
ok('upload: resume saved with name, type and size', resume.status === 201 && resume.data.name === 'Alice_Resume.pdf' && resume.data.contentType === 'application/pdf' && resume.data.size > 0 && !('fileId' in resume.data) && !('userId' in resume.data), JSON.stringify(resume.data));
const cover = await call('/api/documents', { method: 'POST', token: A, form: docForm(PDF('cover'), 'Cover_Letter.pdf') });
const docx = await call('/api/documents', { method: 'POST', token: A, form: docForm(new Blob([Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3])]), 'Portfolio.docx') });
ok('upload: DOCX accepted', docx.status === 201 && /wordprocessingml/.test(docx.data.contentType), docx.data && (docx.data.error || docx.data.contentType));
const fourth = await call('/api/documents', { method: 'POST', token: A, form: docForm(PDF('four'), 'Fourth.pdf') });
ok('upload: at most 3 documents per user', cover.status === 201 && fourth.status === 400 && /at most 3/.test(fourth.data.error), fourth.data && fourth.data.error);
ok("Bob does not see Alice's documents", (await call('/api/documents', { token: Bt })).data.length === 0);
ok("Bob cannot delete Alice's document", (await call('/api/documents/' + cover.data.id, { method: 'DELETE', token: Bt })).status === 404);
ok('odd document id refused', (await call('/api/documents/..%2Fx', { method: 'DELETE', token: A })).status === 404);
ok('owner deletes a document', (await call('/api/documents/' + docx.data.id, { method: 'DELETE', token: A })).data.ok === true
  && (await call('/api/documents', { token: A })).data.length === 2);
const longName = `${'Very_Long_Resume_Name_'.repeat(8)}Final.pdf`; // 185 characters
const longDoc = await call('/api/documents', { method: 'POST', token: A, form: docForm(PDF('long'), longName) });
ok('upload: a long file name is shortened but keeps its extension (no server error)', longDoc.status === 201 && longDoc.data.name.length <= 120 && longDoc.data.name.endsWith('.pdf') && longDoc.data.contentType === 'application/pdf', `${longDoc.status} ${longDoc.data && (longDoc.data.name || longDoc.data.error)}`);
if (longDoc.data && longDoc.data.id) await call('/api/documents/' + longDoc.data.id, { method: 'DELETE', token: A });
const resumeId = resume.data.id;

// ---------- attaching saved documents when scheduling ----------
const emailForm = (fields) => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) f.set(k, v); return f; };
const withDoc = await call('/api/emails', { method: 'POST', token: A, form: emailForm({ to: 'hr-doc@acme.example', subject: 'Resume attached', body: 'Hello', sendNow: 'true', documentIds: JSON.stringify([resumeId]) }) });
ok('schedule with documentIds: the resume is on the job', withDoc.status === 201 && withDoc.data.attachments.length === 1 && withDoc.data.attachments[0].name === 'Alice_Resume.pdf', JSON.stringify(withDoc.data && (withDoc.data.attachments || withDoc.data)));
const mixed = new FormData();
Object.entries({ to: 'hr-mix@acme.example', subject: 'Two files', body: 'Hi', sendAt: new Date(Date.now() + 3600e3).toISOString(), documentIds: `${resumeId},${cover.data.id}` }).forEach(([k, v]) => mixed.set(k, v));
mixed.append('attachments', new Blob(['extra']), 'Certificate.pdf');
const mixedJob = await call('/api/emails', { method: 'POST', token: A, form: mixed });
ok('uploads and documents (comma list) go together', mixedJob.status === 201 && mixedJob.data.attachments.map((a) => a.name).sort().join() === 'Alice_Resume.pdf,Certificate.pdf,Cover_Letter.pdf', JSON.stringify(mixedJob.data));
const stolen = await call('/api/emails', { method: 'POST', token: Bt, form: emailForm({ to: 'x@acme.example', subject: 'Steal', body: 'x', sendNow: 'true', documentIds: resumeId }) });
ok("Bob cannot attach Alice's document", stolen.status === 400 && stolen.data.field === 'documentIds', stolen.data && stolen.data.error);
const tooMany = await call('/api/emails', { method: 'POST', token: A, form: emailForm({ to: 'x@acme.example', subject: 'Many', body: 'x', sendNow: 'true', documentIds: JSON.stringify(['a1', 'a2', 'a3', 'a4']) }) });
ok('at most 3 documents per message', tooMany.status === 400 && tooMany.data.field === 'documentIds');
const received = await waitForMessage('hr-doc@acme.example');
if (received === null) ok('fake SMTP message view not available (skipped attachment check)', true);
else ok('the sent email carries the resume as an attachment', !!received && /Alice_Resume\.pdf/.test(received.text), received ? 'no filename' : 'not received');

// The document must survive its message being sent (its file is never released with the job's files).
await sleep(1000);
const again = await call('/api/emails', { method: 'POST', token: A, form: emailForm({ to: 'hr-again@acme.example', subject: 'Second use', body: 'Hello again', sendNow: 'true', documentIds: resumeId }) });
const second = await waitForMessage('hr-again@acme.example');
ok('a document can be attached again after a message using it was sent', again.status === 201 && (second === null || (!!second && /Alice_Resume\.pdf/.test(second.text))));

// ---------- templates keep documentIds ----------
const tpl = await call('/api/templates', { method: 'PUT', token: A, body: { templates: [{ name: 'Apply QA', to: ['hr@acme.example'], documentIds: [resumeId] }] } });
ok('template saved with documentIds', tpl.status === 200 && tpl.data[0].documentIds.join() === resumeId, JSON.stringify(tpl.data));
const tplBad = await call('/api/templates', { method: 'PUT', token: Bt, body: { templates: [{ name: 'Mine', to: ['x@x.com'], documentIds: [resumeId] }] } });
ok("template cannot use another user's document", tplBad.status === 400, tplBad.data && tplBad.data.error);

// ---------- HR contacts ----------
const zeta = await call('/api/hr-contacts', { method: 'POST', token: A, body: { company: 'Zeta Labs Pvt. Ltd.', email: 'Jobs@ZetaLabs.example' } });
ok('HR contact added (manual, normalized company key, lower-case email)', zeta.status === 201 && zeta.data.companyKey === 'zeta labs' && zeta.data.email === 'jobs@zetalabs.example' && zeta.data.source === 'manual' && !('userId' in zeta.data), JSON.stringify(zeta.data));
const zetaAgain = await call('/api/hr-contacts', { method: 'POST', token: A, body: { company: 'Zeta Labs', email: 'jobs@zetalabs.example' } });
ok('HR contact: adding the same one again says it already existed', zeta.data.existed === false && zetaAgain.status === 200 && zetaAgain.data.existed === true && zetaAgain.data.id === zeta.data.id, JSON.stringify(zetaAgain.data));
ok('HR contact: no-reply address refused', (await call('/api/hr-contacts', { method: 'POST', token: A, body: { company: 'Zeta', email: 'noreply@zeta.example' } })).status === 400);
ok('HR contact: portal address refused', (await call('/api/hr-contacts', { method: 'POST', token: A, body: { company: 'Zeta', email: 'hr@naukri.com' } })).status === 400);
ok('HR contact: invalid email refused', (await call('/api/hr-contacts', { method: 'POST', token: A, body: { company: 'Zeta', email: 'nope' } })).data.field === 'email');
ok('HR contact: company required', (await call('/api/hr-contacts', { method: 'POST', token: A, body: { company: ' ', email: 'a@b.example' } })).data.field === 'company');
const temp = await call('/api/hr-contacts', { method: 'POST', token: A, body: { company: 'Temp Co', email: 'hr@tempco.example' } });
ok('HR contacts search', (await call('/api/hr-contacts?search=zeta', { token: A })).data.total === 1);
ok("Bob does not see Alice's HR contacts", (await call('/api/hr-contacts', { token: Bt })).data.total === 0);
ok("Bob cannot delete Alice's HR contact", (await call('/api/hr-contacts/' + temp.data.id, { method: 'DELETE', token: Bt })).status === 404);
ok('owner deletes an HR contact', (await call('/api/hr-contacts/' + temp.data.id, { method: 'DELETE', token: A })).data.ok === true
  && (await call('/api/hr-contacts', { token: A })).data.total === 1);

// ---------- seed job posts ----------
const mongo = await MongoClient.connect(process.env.MONGODB_URI);
const store = mongo.db(process.env.MONGODB_DB);
const pid = () => crypto.randomBytes(12).toString('hex');
const post = (userId, title, company, location, hrEmail = '') => ({
  id: pid(), userId, portal: 'indeed', externalId: pid(), title, company, location, salary: '', tags: [], url: 'https://in.indeed.com/viewjob?jk=1',
  hrEmail, score: 80, matched: [], reasons: [], scam: null, excluded: false, status: 'new', receivedAt: new Date(), createdAt: new Date(), updatedAt: new Date(),
});
const p1 = post(alice.user.id, 'QA Engineer', 'Acme Testing Pvt Ltd', 'Mumbai', 'hr@acme.example');
const p2 = post(alice.user.id, 'Test Analyst', 'Zeta Labs Private Limited', 'Pune');
const p3 = post(alice.user.id, 'SDET', 'Omega Unknown', 'Delhi');
const p4 = post(alice.user.id, 'Automation Tester', 'Kappa Systems', 'Remote');
const b1 = post(bob.user.id, 'Bob Job', 'Bob Co', 'Goa', 'hr@bobco.example');
await store.collection('job_posts').insertMany([p1, p2, p3, p4, b1]);

const list = (await call('/api/jobfinder/posts?pageSize=50', { token: A })).data.items;
const byId = new Map(list.map((p) => [p.id, p]));
ok('posts list: HR email from the post itself', byId.get(p1.id).hrEmail === 'hr@acme.example' && byId.get(p1.id).hrEmailSource === 'post');
ok('posts list: HR email suggested from contacts by company ("Zeta Labs Private Limited" = "Zeta Labs Pvt. Ltd.")', byId.get(p2.id).hrEmail === 'jobs@zetalabs.example' && byId.get(p2.id).hrEmailSource === 'manual', JSON.stringify(byId.get(p2.id)));
ok('posts list: no HR email when none is known', byId.get(p3.id).hrEmail === '' && byId.get(p3.id).hrEmailSource === null);

// ---------- apply to one post ----------
ok("Bob cannot apply to Alice's post", (await call(`/api/jobfinder/posts/${p4.id}/apply`, { method: 'POST', token: Bt, body: { to: 'x@kappa.example', subject: 's', body: 'b' } })).status === 404);
ok('apply: bad post id -> 404', (await call('/api/jobfinder/posts/nothex/apply', { method: 'POST', token: A, body: { to: 'x@kappa.example', subject: 's', body: 'b' } })).status === 404);
const noSubject = await call(`/api/jobfinder/posts/${p4.id}/apply`, { method: 'POST', token: A, body: { to: 'hire@kappa.example', subject: '', body: 'b' } });
ok('apply: same checks as scheduling (subject required)', noSubject.status === 400 && noSubject.data.field === 'subject');
const applied = await call(`/api/jobfinder/posts/${p4.id}/apply`, { method: 'POST', token: A, body: { to: 'hire@kappa.example', subject: 'Application for Automation Tester', body: 'Please find my resume.', documentIds: [resumeId] } });
ok('apply: email job created with the post id and the resume', applied.status === 201 && applied.data.jobPostId === p4.id && applied.data.to[0] === 'hire@kappa.example' && applied.data.attachments[0].name === 'Alice_Resume.pdf', JSON.stringify(applied.data));
ok('apply: job is in the normal scheduled list', (await call('/api/emails', { token: A })).data.some((j) => j.id === applied.data.id));
const afterApply = new Map((await call('/api/jobfinder/posts?status=any&pageSize=50', { token: A })).data.items.map((p) => [p.id, p]));
ok('apply: post marked applied', afterApply.get(p4.id).status === 'applied');
ok('apply: HR address remembered as "sent" and suggested for the company', afterApply.get(p4.id).hrEmail === 'hire@kappa.example' && afterApply.get(p4.id).hrEmailSource === 'sent');
const sentContact = (await call('/api/hr-contacts?search=kappa', { token: A })).data.items[0];
ok('apply: contact listed with source sent', !!sentContact && sentContact.source === 'sent' && sentContact.companyKey === 'kappa systems', JSON.stringify(sentContact));
const appliedMail = await waitForMessage('hire@kappa.example');
ok('apply: email sent now with the resume attached', appliedMail === null || (!!appliedMail && /Alice_Resume\.pdf/.test(appliedMail.text)));

// ---------- bulk apply ----------
const startAt = new Date(Date.now() + 10 * 60000);
const bulkBody = { subjectTemplate: 'Application: {title} at {company}', bodyTemplate: 'Hello {company} team, I am {name}. Interested in {title} ({location}).', documentIds: [resumeId], gapMinutes: 5 };
ok('bulk: gap below 1 minute refused', (await call('/api/jobfinder/apply-bulk', { method: 'POST', token: A, body: { ...bulkBody, postIds: [p1.id], gapMinutes: 0 } })).data.field === 'gapMinutes');
ok('bulk: gap above 60 minutes refused', (await call('/api/jobfinder/apply-bulk', { method: 'POST', token: A, body: { ...bulkBody, postIds: [p1.id], gapMinutes: 61 } })).status === 400);
ok('bulk: more than 50 posts refused', (await call('/api/jobfinder/apply-bulk', { method: 'POST', token: A, body: { ...bulkBody, postIds: Array.from({ length: 51 }, pid) } })).data.field === 'postIds');
ok('bulk: template required', (await call('/api/jobfinder/apply-bulk', { method: 'POST', token: A, body: { ...bulkBody, subjectTemplate: '', postIds: [p1.id] } })).data.field === 'subject');
const bulk = await call('/api/jobfinder/apply-bulk', { method: 'POST', token: A, body: { ...bulkBody, postIds: [p1.id, p2.id, p3.id, b1.id], startAt: startAt.toISOString() } });
ok('bulk: 2 created, post without email and another user\'s post skipped', bulk.status === 201 && bulk.data.created === 2 && bulk.data.skipped.length === 2
  && bulk.data.skipped.some((s) => s.id === p3.id && /No HR email/.test(s.reason)) && bulk.data.skipped.some((s) => s.id === b1.id && /not found/.test(s.reason)), JSON.stringify(bulk.data && (bulk.data.skipped || bulk.data)));
const [j1, j2] = bulk.data.jobs || [];
ok('bulk: placeholders filled in subject and body', !!j1 && j1.subject === 'Application: QA Engineer at Acme Testing Pvt Ltd' && j1.body.includes('I am Alice Sharma') && j1.body.includes('(Mumbai)')
  && j2.subject === 'Application: Test Analyst at Zeta Labs Private Limited', j1 && j1.subject);
ok('bulk: sent to the post / suggested HR emails', !!j1 && j1.to[0] === 'hr@acme.example' && j2.to[0] === 'jobs@zetalabs.example');
ok('bulk: send times staggered by the gap', !!j1 && Math.abs(Date.parse(j1.sendAt) - startAt.getTime()) < 1000 && Date.parse(j2.sendAt) - Date.parse(j1.sendAt) === 5 * 60000, j1 && `${j1.sendAt} ${j2.sendAt}`);
ok('bulk: every job carries the resume and its post id', !!j1 && j1.attachments[0].name === 'Alice_Resume.pdf' && j2.attachments[0].name === 'Alice_Resume.pdf' && j1.jobPostId === p1.id && j2.jobPostId === p2.id);
const jobDocs = await store.collection('jobs').find({ id: { $in: [j1 && j1.id, j2 && j2.id] } }).toArray();
ok('bulk: one stored copy of the attachment shared by the jobs', jobDocs.length === 2 && jobDocs[0].attachments[0].fileId === jobDocs[1].attachments[0].fileId);
const afterBulk = new Map((await call('/api/jobfinder/posts?status=any&pageSize=50', { token: A })).data.items.map((p) => [p.id, p]));
ok('bulk: created posts marked applied, skipped one untouched', afterBulk.get(p1.id).status === 'applied' && afterBulk.get(p2.id).status === 'applied' && afterBulk.get(p3.id).status === 'new');
ok("bulk: Bob's post untouched", (await store.collection('job_posts').findOne({ id: b1.id })).status === 'new');
const repeatBulk = await call('/api/jobfinder/apply-bulk', { method: 'POST', token: A, body: { ...bulkBody, postIds: [p1.id] } });
ok('bulk: a job already applied to is never emailed twice', repeatBulk.data.created === 0 && /Already applied/.test((repeatBulk.data.skipped[0] || {}).reason || ''), JSON.stringify(repeatBulk.data));
// Two bulk requests at the same moment for the same post: only one email is created.
const raceA = post(alice.user.id, 'Race Tester', 'Race Co', 'Pune', 'hr@raceco.example');
await store.collection('job_posts').insertOne(raceA);
const raceBody = { ...bulkBody, postIds: [raceA.id], startAt: new Date(Date.now() + 30 * 60000).toISOString() };
const [race1, race2] = await Promise.all([
  call('/api/jobfinder/apply-bulk', { method: 'POST', token: A, body: raceBody }),
  call('/api/jobfinder/apply-bulk', { method: 'POST', token: A, body: raceBody }),
]);
const raceJobs = await store.collection('jobs').countDocuments({ jobPostId: raceA.id });
ok('bulk: two requests at the same time never both email the same job', raceJobs === 1 && (race1.data.created || 0) + (race2.data.created || 0) === 1, `${raceJobs} jobs, created ${race1.data.created}+${race2.data.created}`);

// A follow-up email on a job that moved on (e.g. Interview) keeps its stage.
await call(`/api/jobfinder/posts/${p4.id}`, { method: 'PATCH', token: A, body: { status: 'interview' } });
await store.collection('job_posts').updateOne({ id: p4.id }, { $set: { followUpAt: new Date(Date.now() - 86400e3) } });
const followUp = await call(`/api/jobfinder/posts/${p4.id}/apply`, { method: 'POST', token: A, body: { to: 'hire@kappa.example', subject: 'Following up – Automation Tester', body: 'Just following up.' } });
const afterFollowUp = new Map((await call('/api/jobfinder/posts?status=any&pageSize=50', { token: A })).data.items.map((p) => [p.id, p]));
ok('follow-up email keeps an Interview job in Interview', followUp.status === 201 && afterFollowUp.get(p4.id).status === 'interview', afterFollowUp.get(p4.id) && afterFollowUp.get(p4.id).status);
ok('follow-up email moves the next follow-up reminder 7 days ahead', Math.abs(Date.parse(afterFollowUp.get(p4.id).followUpAt) - Date.now() - 7 * 86400e3) < 120e3, afterFollowUp.get(p4.id).followUpAt);

// Cancelling one shared job must not delete the file the other still needs.
await call('/api/emails/' + j1.id, { method: 'DELETE', token: A });
const sharedFile = await store.collection('attachments').findOne({ id: jobDocs[0].attachments[0].fileId });
ok('cancelling one bulk job keeps the shared file for the others', !!sharedFile);

// ---------- account deletion removes documents and HR contacts ----------
const bobDoc = await call('/api/documents', { method: 'POST', token: Bt, form: docForm(PDF('bob'), 'Bob_CV.pdf') });
await call('/api/hr-contacts', { method: 'POST', token: Bt, body: { company: 'Bob Co', email: 'hr@bobco.example' } });
const bobDocStored = bobDoc.data && (await store.collection('documents').findOne({ id: bobDoc.data.id }));
const ADM = (await call('/api/login', { method: 'POST', body: { username: process.env.TEST_ADMIN_USER, password: process.env.TEST_ADMIN_PASSWORD } })).data.token;
await call('/api/admin/users/' + bob.user.id, { method: 'PATCH', token: ADM, body: { active: false } });
const removed = await call('/api/admin/users/' + bob.user.id, { method: 'DELETE', token: ADM });
ok('admin delete: documents, their files and HR contacts of the user are removed', removed.status === 200 && !!bobDocStored
  && !(await store.collection('attachments').findOne({ id: bobDocStored.fileId }))
  && (await store.collection('documents').countDocuments({ userId: bob.user.id })) === 0
  && (await store.collection('hr_contacts').countDocuments({ userId: bob.user.id })) === 0);
ok("admin delete: Alice's documents untouched", (await call('/api/documents', { token: A })).data.length === 2);

await mongo.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
