/* Job application template: fill in your details once, get a professional
   email (subject + message) or a short WhatsApp message for any job field. */
(() => {
  const $ = (s) => document.querySelector(s);
  const KEY = 'es_job_profile';
  const FIELDS = ['name', 'role', 'exp', 'skills', 'qualification', 'company', 'notice', 'phone', 'link'];

  const clean = (s) => String(s || '').trim().replace(/\s+/g, ' ');
  const article = (w) => (/^[aeiou]/i.test(w) ? 'an' : 'a');
  function skillList(s) {
    return [...new Set(String(s || '').split(/[,;\n]+/).map(clean).filter(Boolean))];
  }
  function joinWords(list) {
    if (list.length <= 1) return list.join('');
    return list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1];
  }
  function expText(exp) {
    if (exp === 'fresher') return '';
    if (exp === '0.5') return 'six months of';
    if (exp === '10+') return 'over 10 years of';
    return `${exp} year${exp === '1' ? '' : 's'} of`;
  }
  function noticeText(n) {
    return { immediate: 'I can join immediately', '15': 'My notice period is 15 days', '30': 'My notice period is 30 days',
      '60': 'My notice period is 60 days', '90': 'My notice period is 90 days' }[n] || '';
  }
  function signature(p) {
    return [p.name, p.phone && `Phone: ${p.phone}`, p.link && p.link].filter(Boolean).join('\n');
  }

  // Plain, specific wording – no filler phrases, so it reads like a person wrote it.
  // `target` (optional) = { title, company } of one job: the email then applies for that job by name.
  function generate(p, channel, tone, target) {
    const name = clean(p.name);
    const first = name.split(' ')[0];
    const role = clean(p.role);
    const skills = skillList(p.skills);
    const main = skills.slice(0, 3);
    const extra = skills.slice(3);
    const fresher = p.exp === 'fresher';
    const company = clean(p.company);
    const qual = clean(p.qualification);
    const expWords = fresher ? '' : expText(p.exp).replace(/ of$/, '');
    const expShort = fresher ? 'Fresher' : (p.exp === '10+' ? '10+ Yrs' : p.exp === '0.5' ? '6 Months' : `${p.exp} Yr${p.exp === '1' ? '' : 's'}`);
    const join = fresher ? 'I can join immediately.' : ({ immediate: 'I can join immediately.', '15': 'My notice period is 15 days.',
      '30': 'My notice period is 30 days.', '60': 'My notice period is 60 days.', '90': 'My notice period is 90 days.' }[p.notice] || '');
    const contact = [p.phone, p.link].filter(Boolean);
    const sign = (word) => [word, name, ...contact].join('\n');
    const jobTitle = target ? clean(target.title) : '';
    const jobAt = target && clean(target.company) ? ` at ${clean(target.company)}` : '';
    const askFor = jobTitle ? `I'm writing to apply for the ${jobTitle} role${jobAt}.` : `I'm writing to ask about ${role} openings at your company.`;
    const lines = (arr) => arr.filter((l) => l !== null && l !== undefined && l !== false).join('\n').replace(/\n{3,}/g, '\n\n').trim();

    // ---------- WhatsApp ----------
    if (channel === 'whatsapp') {
      const who = fresher
        ? `Hi, this is ${name}.${qual ? ` I've just completed my ${qual} and` : ' I'} I'm looking for my first role as ${article(role)} ${role}.`
        : `Hi, this is ${name}. I'm ${article(role)} ${role} with ${expWords} of experience${company ? `, currently at ${company}` : ''}.`;
      return {
        subject: '',
        body: lines([
          who,
          main.length ? `${fresher ? "I've worked with" : 'I mostly work with'} ${joinWords(skills.slice(0, 4))}.` : null,
          '',
          `Are you hiring for this role? I've attached my resume. ${join}`.trim(),
          '',
          `Thanks,\n${first}${p.phone ? '\n' + p.phone : ''}`,
        ]),
      };
    }

    // ---------- Email ----------
    const subject = `${role} – ${expShort}${main.length ? ' – ' + main.join(', ') : ''} – ${name}`;
    let intro;
    let work;
    if (fresher) {
      intro = `${askFor} ${qual ? `I recently completed my ${qual}, and I'm` : `I'm`} looking for my first full-time role in this area.`;
      work = main.length ? `Through college projects and self-study I've worked with ${joinWords(main)}${extra.length ? `, and I've also used ${joinWords(extra)}` : ''}.` : null;
    } else {
      intro = `${askFor} I have ${expWords} of experience as ${article(role)} ${role}${company ? `, and I'm currently working at ${company}` : ''}.`;
      work = main.length ? `Most of my day-to-day work involves ${joinWords(main)}.${extra.length ? ` I'm also comfortable with ${joinWords(extra)}.` : ''}` : null;
    }

    let body;
    if (tone === 'short') {
      body = lines([
        'Dear Hiring Manager,',
        '',
        jobTitle ? askFor : null,
        fresher
          ? `I'm a ${qual ? qual + ' ' : ''}fresher looking for ${article(role)} ${role} role${main.length ? `, with hands-on practice in ${joinWords(main)}` : ''}.`
          : `I'm ${article(role)} ${role} with ${expWords} of experience${main.length ? ` in ${joinWords(main)}` : ''}, and I'm looking for a new role.`,
        '',
        `My resume is attached. ${join}`.trim(),
        '',
        sign('Regards,'),
      ]);
    } else if (tone === 'friendly') {
      body = lines([
        'Hi,',
        '',
        jobTitle
          ? `I saw your opening for ${jobTitle}${jobAt} and I'd like to apply. ${fresher ? `${qual ? `I've just finished my ${qual} and ` : ''}I'm keen to start my career in this field.` : `I've been working as ${article(role)} ${role} for ${expWords}${company ? `, currently at ${company}` : ''}.`}`
          : fresher
          ? `I wanted to check if your team has any openings for ${article(role)} ${role}. ${qual ? `I've just finished my ${qual} and ` : ''}I'm keen to start my career in this field.`
          : `I wanted to check if your team is hiring for ${article(role)} ${role}. I've been working in this role for ${expWords}${company ? `, currently at ${company}` : ''}.`,
        '',
        work,
        work ? '' : null,
        `My resume is attached. ${join} I'd be happy to share more details or have a quick call whenever it suits you.`.replace(/\s+/g, ' ').trim(),
        '',
        sign('Thanks,'),
      ]);
    } else {
      body = lines([
        'Dear Hiring Manager,',
        '',
        intro,
        '',
        work,
        work ? '' : null,
        fresher
          ? `I pick things up quickly and I'm ready to put in the work to learn. I've attached my resume, and I'd really appreciate the chance to interview. ${join}`
          : `I've attached my resume for your review. If my profile matches any current or upcoming openings, I'd be glad to discuss it further. ${join}`,
        '',
        sign('Thank you,'),
      ]);
    }
    return { subject, body: body.replace(/ +\n/g, '\n') };
  }

  // The job details the user saved with "Generate message" (name, role and skills filled), or null.
  function savedProfile() {
    try {
      const profile = JSON.parse(localStorage.getItem(KEY) || 'null');
      return profile && clean(profile.name) && clean(profile.role) && skillList(profile.skills).length ? profile : null;
    } catch { return null; }
  }
  // Email text for applying to one job with the saved details; null when nothing is saved.
  function forJob(job) {
    const profile = savedProfile();
    if (!profile) return null;
    const tone = profile.tone || (document.querySelector('input[name=tplTone]:checked') || {}).value || 'formal';
    return generate(profile, 'email', tone, job);
  }

  window.JobTemplate = { generate, savedProfile, forJob };

  // ---------- UI ----------
  const form = $('#tplBox');
  if (!form) return;
  const get = (f) => $('#tpl-' + f);

  // Remember the profile so it only has to be typed once.
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    FIELDS.forEach((f) => { if (saved[f] != null && get(f)) get(f).value = saved[f]; });
  } catch { /* ignore */ }
  function toggleNotice() {
    $('#tpl-notice-wrap').classList.toggle('hidden', get('exp').value === 'fresher');
    $('#tpl-company-wrap').classList.toggle('hidden', get('exp').value === 'fresher');
  }
  get('exp').addEventListener('change', toggleNotice);
  toggleNotice();

  function setErr(f, on) {
    get(f).classList.toggle('bad-input', on);
  }
  $('#tplGenerate').addEventListener('click', () => {
    const p = {};
    FIELDS.forEach((f) => { p[f] = get(f) ? get(f).value.trim() : ''; });
    const missing = [];
    if (!p.name) missing.push('name');
    if (!p.role) missing.push('role');
    if (!skillList(p.skills).length) missing.push('skills');
    FIELDS.forEach((f) => get(f) && setErr(f, missing.includes(f)));
    const msg = $('#tplMsg');
    if (missing.length) {
      msg.className = 'field-msg err';
      msg.textContent = 'Please fill: ' + missing.map((m) => ({ name: 'Your name', role: 'Job role', skills: 'Skills' }[m])).join(', ');
      return;
    }
    if (p.phone && !/^[+\d][\d\s\-()]{7,}$/.test(p.phone)) {
      setErr('phone', true);
      msg.className = 'field-msg err';
      msg.textContent = 'Phone number looks wrong.';
      return;
    }
    localStorage.setItem(KEY, JSON.stringify(p));

    const channel = document.querySelector('[data-channel].active')?.dataset.channel || 'email';
    const tone = document.querySelector('input[name=tplTone]:checked')?.value || 'formal';
    const out = generate(p, channel, tone);
    const subject = $('#subject');
    const body = $('#body');
    if (body.value.trim() && !confirm('Replace the current message with the generated one?')) return;
    if (channel === 'email') { subject.value = out.subject; subject.dispatchEvent(new Event('input')); }
    body.value = out.body;
    body.dispatchEvent(new Event('input'));
    $('#isHtml').checked = false;
    msg.className = 'field-msg ok';
    const hasFile = document.querySelectorAll('#fileList li').length > 0;
    msg.textContent = `${channel === 'email' ? 'Subject and message' : 'WhatsApp message'} filled in below – you can edit them.` +
      (hasFile ? '' : ' Don\'t forget to attach your resume (PDF).');
    form.open = false;
    body.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  $('#tplClear').addEventListener('click', () => {
    FIELDS.forEach((f) => { if (get(f)) { get(f).value = f === 'exp' ? '2' : ''; setErr(f, false); } });
    localStorage.removeItem(KEY);
    toggleNotice();
  });

})();
