// Scores a job (0-100) against the user's profile and explains why. No AI: plain keyword rules.
// Alert emails only carry title, company, city, salary and tags, so that is what is matched.
const { learningAdjustment } = require('./learning');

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
  /registration (fee|charges?)/i, /security deposit/i, /\bpay(ment)? (to|before) (join|apply)/i,
  // Money asked from the applicant, not job titles like "Investment Banking Analyst".
  /\binvest(ment)?\s+(is\s+)?(required|needed|of)\b/i, /\binvest\s*(₹|rs\b|inr\b|\d)/i, /\b(pay|refundable|small)\s+(a\s+)?deposit\b/i, /\bdeposit\s+(required|of|₹|rs\b)/i,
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

// ---------- salary ----------
const round2 = (value) => Math.round((value + Number.EPSILON) * 100) / 100;
const SALARY_HINT = /(₹|\brs\b|\binr\b|lpa|\blacs?\b|\blakhs?\b|\d\s*l\b|\d\s*k\b|month|year|annum|\bpa\b|p\.a|\bctc\b|\bpm\b)/;
const MONTHLY = /(month|\bpm\b|p\.m\b|\/mo\b|\bmo\b)/;
const LAKHS = /(lpa|\blacs?\b|\blakhs?\b|\d\s*l\b)/;

// Raise this whenever scoring or salary/seniority reading changes: saved posts with an older version are
// rescored once at the next server start (see jobfinder upgradeOldPosts).
const SCORE_VERSION = 3; // 3: group key has the city; narrower "invest" scam words
const MONTHLY_LOOKS_YEARLY = 200000; // rupees: a "monthly" amount this big is really a yearly one

// Salary text -> { min, max } in lakhs per annum, or null when it cannot be read.
// "₹28,000 a month" -> 3.36; "₹53,500 - ₹96,300 a year" -> 0.54-0.96; "3-6.5 Lacs PA" -> 3-6.5; "45k per month" -> 5.4.
function salaryLpa(text) {
  const raw = String(text || '').toLowerCase().replace(/(\d),(?=\d)/g, '$1');
  if (!/\d/.test(raw) || !SALARY_HINT.test(raw)) return null;
  const amounts = [...raw.matchAll(/(\d+(?:\.\d+)?)\s*(k\b)?/g)].slice(0, 2).map((m) => Number(m[1]) * (m[2] ? 1000 : 1));
  if (!amounts.length) return null;
  const monthly = MONTHLY.test(raw);
  const toLpa = (amount) => {
    if (LAKHS.test(raw)) return monthly ? amount * 12 : amount;
    // Portals often label yearly pay "a month" ("₹2,00,000 - ₹4,80,000 a month"): ₹2 lakh or more per month
    // is not realistic for these jobs, so such a number is read as yearly.
    if (monthly) return amount >= MONTHLY_LOOKS_YEARLY ? amount / 100000 : (amount * 12) / 100000;
    if (/(year|annum|\bpa\b|p\.a|\bctc\b)/.test(raw)) return amount / 100000;
    return amount >= 100000 ? amount / 100000 : (amount * 12) / 100000; // no period given: small amounts are monthly
  };
  const values = amounts.map(toLpa).map(round2).sort((a, b) => a - b);
  const min = values[0];
  const max = values[values.length - 1];
  if (!(max >= 0.1 && max <= 1000)) return null;
  return { min, max };
}

// ---------- seniority ----------
const LEVEL_WORDS = [
  ['lead', /\b(lead|principal|manager|head|architect|director)\b/],
  ['senior', /\b(senior|sr|ii|iii|iv)\b/],
  ['intern', /\b(intern|internship|trainee|apprentice)\b/],
  ['junior', /\b(junior|jr|fresher|freshers|associate|entry level|graduate)\b/],
];
// 'intern' | 'junior' | 'mid' | 'senior' | 'lead' | null, from title words, else from the experience range.
function seniorityOf(job) {
  const words = ` ${String(job.title || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
  const hit = LEVEL_WORDS.find(([, pattern]) => pattern.test(words));
  if (hit) return hit[0];
  const range = expRange(job.experience);
  if (!range) return null;
  if (range[0] <= 1) return 'junior';
  if (range[0] <= 4) return 'mid';
  if (range[0] <= 7) return 'senior';
  return 'lead';
}

// Points for the job's level against the user's years of experience: { points, reason }.
function seniorityFit(level, years) {
  if (!level || years === null) return { points: 0, reason: '' };
  const fits = (points) => ({ points, reason: `Fits your level (${level})` });
  if (years < 2) {
    if (level === 'junior' || level === 'intern') return fits(8);
    if (level === 'senior' || level === 'lead') return { points: -15, reason: `Too senior for you (${level})` };
  } else if (years < 6) {
    if (level === 'mid' || level === 'junior') return fits(5);
    if (level === 'lead') return { points: -10, reason: `Too senior for you (${level})` };
  } else {
    if (level === 'senior' || level === 'lead') return fits(8);
    if (level === 'intern') return { points: -15, reason: `Too junior for you (${level})` };
  }
  return { points: 0, reason: '' };
}

// ---------- keywords and synonyms ----------
// One keyword also finds related titles. A keyword in a group matches every other phrase of that group.
const SYNONYM_GROUPS = [
  ['qa', 'quality assurance', 'tester', 'test engineer', 'sdet', 'software testing', 'qa engineer', 'test analyst'],
  ['automation', 'automation testing', 'test automation', 'selenium', 'playwright', 'cypress'],
  ['developer', 'engineer', 'programmer'],
  ['frontend', 'front end', 'react', 'ui developer'],
  ['backend', 'back end', 'node', 'api developer'],
  ['quality control', 'qc', 'inspection', 'quality engineer'],
  ['mechanical', 'production', 'manufacturing'],
];
const GROUPS = SYNONYM_GROUPS.map((group) => group.map((phrase) => norm(phrase).trim()));
const synonymsOf = (keyword) => {
  const key = norm(keyword).trim();
  return uniq(GROUPS.filter((group) => group.includes(key)).flat()).filter((phrase) => phrase !== key);
};
const wordsOf = (phrase) => norm(phrase).trim().split(' ');

// Keywords found in the title, directly or through a synonym. One title word is never counted twice:
// a synonym only counts when none of its words were already matched.
function matchKeywords(title, keywords) {
  const direct = uniq(keywords.filter((word) => has(title, word)));
  const usedWords = new Set(direct.flatMap(wordsOf));
  const viaSynonym = [];
  for (const keyword of uniq(keywords)) {
    if (direct.includes(keyword)) continue;
    const phrase = synonymsOf(keyword).find((candidate) => has(title, candidate) && !wordsOf(candidate).some((word) => usedWords.has(word)));
    if (!phrase) continue;
    wordsOf(phrase).forEach((word) => usedWords.add(word));
    viaSynonym.push({ keyword, phrase });
  }
  return { direct, viaSynonym };
}

// Facts read from the job itself (stored on every post).
const jobFacts = (job) => ({ salaryLpa: salaryLpa(job.salary), seniority: seniorityOf(job) });

// profile: { keywords: [], cities: [], exclude: [], remoteOk: true, experienceYears: number|null, learning?: { tokens, companies } }
function scoreJob(job, profile) {
  const facts = jobFacts(job);
  const title = norm(job.title);
  const everything = norm(`${job.title} ${job.company} ${job.location}`);
  const reasons = [];
  const excluded = (profile.exclude || []).find((word) => has(everything, word));
  if (excluded) return { score: 0, matched: [], reasons: [`Excluded word "${excluded}"`], excluded: true, scam: scamReason(job), ...facts };

  const { direct, viaSynonym } = matchKeywords(title, profile.keywords || []);
  const matched = uniq([...direct, ...viaSynonym.map((hit) => hit.keyword)]);
  let score = matched.length ? 50 + Math.min(20, (matched.length - 1) * 10) : 0;
  if (direct.length) reasons.push(`Title matches: ${direct.join(', ')}`);
  viaSynonym.forEach((hit) => reasons.push(`Matches: ${hit.phrase} (≈ ${hit.keyword})`));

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
  const level = seniorityFit(facts.seniority, years);
  if (level.points) { score += level.points; reasons.push(level.reason); }
  if ((job.tags || []).some((tag) => /eas(y|ily) apply/i.test(tag))) { score += 5; reasons.push('Easy apply'); }
  if ((job.tags || []).some((tag) => /just posted|actively recruiting/i.test(tag))) score += 5;

  const learned = learningAdjustment(job, profile.learning);
  if (learned.boost) { score += learned.boost; reasons.push('You applied to similar jobs'); }
  if (learned.penalty) { score -= learned.penalty; reasons.push('You often ignore similar jobs'); }

  const scam = scamReason(job);
  if (scam) score = Math.min(score, 30);
  return { score: Math.max(0, Math.min(100, score)), matched, reasons, excluded: false, scam, ...facts };
}

module.exports = { scoreJob, keywordsFromResume, salaryLpa, seniorityOf, jobFacts, SKILLS, SYNONYM_GROUPS, SCORE_VERSION };
