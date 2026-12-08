// Job-alert parsers: synthetic samples (always) + real alert emails in tests/fixtures/private (if present, never committed).
const fs = require('fs');
const path = require('path');
const { simpleParser } = require('mailparser');
const { parseAlert } = require('../../src/services/jobfinder/parsers');
const { scoreJob, keywordsFromResume } = require('../../src/services/jobfinder/matcher');

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  -> ' + extra : ''}`); };
const byName = Object.fromEntries(require('../fixtures/alerts.json').map((a) => [a.name, parseAlert({ ...a, date: new Date() })]));

(async () => {
  // ---------- synthetic samples ----------
  const [qa, mech, scam] = byName.indeed;
  ok('indeed: 3 jobs, duplicate links of one job counted once', byName.indeed.length === 3);
  ok('indeed: fields split correctly', qa.title === 'QA Engineer' && qa.company === 'Acme Testing Pvt Ltd' && qa.location === 'Mumbai, Maharashtra' && /30,000/.test(qa.salary));
  ok('indeed: clean job link built from jk', qa.url === 'https://in.indeed.com/viewjob?jk=aaa111');
  ok('indeed: tags', qa.tags.includes('Easily apply') && mech.tags.includes('Just posted'));
  ok('linkedin: company and city split on "·", workplace as tag', byName.linkedin[0].company === 'Beta Soft' && byName.linkedin[0].location === 'Pune, Maharashtra, India' && byName.linkedin[0].tags.includes('Hybrid'));
  ok('linkedin: tracking removed from link', byName.linkedin[0].url === 'https://www.linkedin.com/jobs/view/1001/');
  ok('naukri: rating dropped, salary and experience read', byName.naukri[0].company === 'Gamma Tech' && byName.naukri[0].location === 'Mumbai' && byName.naukri[0].salary === '5-8 Lacs PA' && byName.naukri[0].experience === '2-5 yrs');
  ok('naukri: "Yes/No" feedback links ignored', byName.naukri.length === 2);
  ok('generic portal (foundit): job found, manage/unsubscribe links ignored', byName.foundit.length === 1 && byName.foundit[0].title === 'QA Analyst' && byName.foundit[0].company === 'Delta Corp');
  ok('HR email read from the card text ("Send CV to ...")', qa.hrEmail === 'hr@acme.example', qa.hrEmail);
  ok('HR email read from a mailto: link (lower-cased, query removed)', byName.foundit[0].hrEmail === 'careers@delta.example', byName.foundit[0].hrEmail);
  ok('no-reply and job-portal addresses are not HR emails', mech.hrEmail === '' && byName.naukri.every((job) => job.hrEmail === ''), mech.hrEmail);
  // ---------- unsafe links and look-alike senders ----------
  const card = (href, title) => `<table><tr><td><a href="${href}">${title}</a><div>Acme Corp</div><div>Mumbai</div></td></tr></table>`;
  const tricky = parseAlert({
    from: 'alerts@careers.example', date: new Date(),
    html: card('javascript:alert(1)//jobs/qa-engineer', 'Senior QA Engineer') + card('data:text/html,jobs', 'Automation Tester Role') + card('https://careers.example/jobs/42', 'Test Analyst Position'),
  });
  ok('generic: only http(s) job links are kept', tricky.length === 1 && tricky[0].url === 'https://careers.example/jobs/42', tricky.map((j) => j.url).join(' '));
  const { portalNameOf } = require('../../src/services/jobfinder/parsers');
  ok('look-alike sender domains use the generic parser', portalNameOf('a@evilnaukri.com').name !== 'naukri' && portalNameOf('a@notlinkedin.com').name !== 'linkedin' && portalNameOf('a@fakeindeed.com').name !== 'indeed');
  ok('real portal subdomains still match', portalNameOf('a@jobalert.indeed.com').name === 'indeed' && portalNameOf('a@mail.naukri.com').name === 'naukri' && portalNameOf('a@indeed.co.in').name === 'indeed');
  const spoofed = parseAlert({
    from: 'naukrialerts@naukri.com', date: new Date(),
    html: card('javascript:x//naukri.com/job-listings-qa-1234567890', 'QA Engineer') + card('https://evil.example/naukri.com/job-listings-qa-1234567891', 'QA Lead Engineer'),
  });
  ok('naukri: links must be on naukri.com itself', spoofed.length === 0, spoofed.map((j) => j.url).join(' '));
  const indeedSpoof = parseAlert({ from: 'donotreply@jobalert.indeed.com', date: new Date(), html: card('https://evil.example/?u=indeed.com/viewjob&jk=abc', 'QA Engineer') });
  ok('indeed: links must be on an indeed domain', indeedSpoof.length === 0, indeedSpoof.map((j) => j.url).join(' '));
  ok('salary words inside names are not salaries', !byName.indeed.some((j) => j.salary && !/\d/.test(j.salary)));

  // ---------- matcher ----------
  const profile = { keywords: ['qa', 'tester', 'automation'], cities: ['mumbai'], exclude: ['voice'], experienceYears: 3, remoteOk: true };
  const s1 = scoreJob(qa, profile);
  ok('matcher: QA job in Mumbai scores high with reasons', s1.score >= 70 && s1.matched.includes('qa') && s1.reasons.some((r) => /city/i.test(r)), `${s1.score}`);
  ok('matcher: unrelated job scores low', scoreJob(mech, profile).score < 30);
  ok('matcher: excluded word gives 0', scoreJob(byName.naukri[1], profile).score === 0);
  ok('matcher: fake job flagged and capped', !!scoreJob(scam, profile).scam && scoreJob(scam, profile).score <= 30);
  ok('matcher: experience outside range lowers score', scoreJob({ ...byName.naukri[0], experience: '8-12 yrs' }, profile).score < scoreJob(byName.naukri[0], profile).score);
  ok('resume keywords found', keywordsFromResume('QA engineer: manual testing, Selenium, Playwright, SQL').includes('selenium'));

  // ---------- real alert emails (optional, local only) ----------
  const dir = path.join(__dirname, '..', 'fixtures', 'private');
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.eml')) : [];
  if (!files.length) console.log('(no private alert emails – real-email checks skipped)');
  for (const file of files) {
    const mail = await simpleParser(fs.readFileSync(path.join(dir, file)));
    const jobs = parseAlert({ from: mail.from.value[0].address, html: mail.html, date: mail.date });
    const bad = jobs.filter((j) => !j.title || !j.company || !j.location || (j.salary && !/\d/.test(j.salary)));
    ok(`real email ${file}: ${jobs.length} jobs, all fields clean`, jobs.length > 0 && bad.length === 0, bad.slice(0, 2).map((j) => j.title).join('; '));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
