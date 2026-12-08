// Scores a job (0-100) against the user's profile and explains why. No AI: plain keyword rules.
// Alert emails only carry title, company, city, salary and tags, so that is what is matched.

const norm = (text) => ` ${String(text || '').toLowerCase().replace(/[^a-z0-9+#.]+/g, ' ').trim()} `;
const has = (haystack, phrase) => { const p = norm(phrase).trim(); return p.length > 1 && haystack.includes(` ${p} `); };
const uniq = (list) => [...new Set(list.map((item) => String(item).trim()).filter(Boolean))];

// Skills and job words we can recognise in a resume. Users can add their own keywords too.
const SKILLS = [
  // software testing / QA
  'manual testing', 'automation testing', 'test automation', 'software testing', 'qa', 'quality assurance', 'tester', 'test engineer',
  'selenium', 'playwright', 'cypress', 'appium', 'testng', 'junit', 'cucumber', 'bdd', 'jmeter', 'postman', 'api testing', 'rest assured',
  'jira', 'sql', 'java', 'python', 'javascript', 'typescript', 'c#', 'git', 'jenkins', 'ci cd', 'agile', 'scrum', 'regression testing',
  'functional testing', 'performance testing', 'mobile testing', 'web testing', 'sdlc', 'stlc', 'bug tracking', 'test cases',
  // engineering / quality / production
  'quality control', 'quality engineer', 'qc', 'qms', 'iso 9001', 'six sigma', 'kaizen', '5s', 'lean', 'root cause analysis', 'capa',
  'ppap', 'apqp', 'fmea', 'spc', 'msa', 'inspection', 'supplier quality', 'mechanical', 'production', 'manufacturing', 'autocad',
  'solidworks', 'catia', 'creo', 'gd&t', 'cnc', 'maintenance', 'planning', 'procurement', 'civil', 'electrical',
  // general
  'react', 'node', 'mern', 'html', 'css', 'excel', 'power bi', 'data analyst', 'customer support', 'fresher',
];

// Picks known skills that appear in the resume text, longest phrases first.
function keywordsFromResume(text) {
  const hay = norm(text);
  return SKILLS.filter((skill) => has(hay, skill)).sort((a, b) => b.length - a.length).slice(0, 25);
}

// Words that often mean a fake or paid "job". Jobs are flagged, not hidden.
const SCAM_PATTERNS = [
  /registration (fee|charges?)/i, /security deposit/i, /\bpay(ment)? (to|before) (join|apply)/i, /\binvest(ment)?\b/i,
  /earn (daily|upto|up to|₹|rs)/i, /work from home.*(earn|daily|per day)/i, /\b(whatsapp|telegram)\b/i, /typing (job|work)/i,
  /data entry.*(home|part time)/i, /no interview/i, /100% (job|placement)/i, /per day/i,
];
const scamReason = (job) => {
  const text = `${job.title} ${job.company}`;
  const hit = SCAM_PATTERNS.find((re) => re.test(text));
  return hit ? 'Looks like a paid or fake job – be careful' : '';
};

// Experience in years from text like "2-4 yrs".
const expRange = (text) => { const m = String(text || '').match(/(\d+)\s*-\s*(\d+)/); return m ? [Number(m[1]), Number(m[2])] : null; };

// profile: { keywords: [], cities: [], exclude: [], remoteOk: true, experienceYears: number|null }
function scoreJob(job, profile) {
  const title = norm(job.title);
  const everything = norm(`${job.title} ${job.company} ${job.location}`);
  const reasons = [];
  const excluded = (profile.exclude || []).find((word) => has(everything, word));
  if (excluded) return { score: 0, matched: [], reasons: [`Excluded word "${excluded}"`], excluded: true, scam: scamReason(job) };

  const matched = uniq((profile.keywords || []).filter((word) => has(title, word)));
  let score = matched.length ? 50 + Math.min(20, (matched.length - 1) * 10) : 0;
  if (matched.length) reasons.push(`Title matches: ${matched.join(', ')}`);

  const location = norm(job.location);
  const remote = (job.tags || []).some((tag) => /remote/i.test(tag)) || has(location, 'remote');
  const cities = profile.cities || [];
  if (!cities.length) score += 10;
  else if (cities.some((city) => has(location, city))) { score += 20; reasons.push('In your city'); }
  else if (remote && profile.remoteOk !== false) { score += 15; reasons.push('Remote'); }
  else reasons.push('Other city');

  const range = expRange(job.experience);
  const years = Number.isFinite(profile.experienceYears) ? profile.experienceYears : null;
  if (range && years !== null) {
    if (years >= range[0] - 1 && years <= range[1] + 1) { score += 10; reasons.push(`Experience fits (${job.experience})`); } else { score -= 15; reasons.push(`Needs ${job.experience}`); }
  }
  if ((job.tags || []).some((tag) => /easy(ily)? apply/i.test(tag))) { score += 5; reasons.push('Easy apply'); }
  if ((job.tags || []).some((tag) => /just posted|actively recruiting/i.test(tag))) score += 5;

  const scam = scamReason(job);
  if (scam) score = Math.min(score, 30);
  return { score: Math.max(0, Math.min(100, score)), matched, reasons, excluded: false, scam };
}

module.exports = { scoreJob, keywordsFromResume, SKILLS };
