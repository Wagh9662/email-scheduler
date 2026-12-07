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

  function generate(p, channel, tone) {
    const name = clean(p.name);
    const role = clean(p.role);
    const skills = skillList(p.skills);
    const fresher = p.exp === 'fresher';
    const exp = expText(p.exp);
    const notice = fresher ? '' : noticeText(p.notice);
    const company = clean(p.company);
    const qual = clean(p.qualification);
    const expShort = fresher ? 'Fresher' : (p.exp === '10+' ? '10+ Years' : `${p.exp === '0.5' ? '6 Months' : p.exp + (p.exp === '1' ? ' Year' : ' Years')}`);

    // ---------- WhatsApp: short and direct ----------
    if (channel === 'whatsapp') {
      const intro = fresher
        ? `Hello, I'm ${name}${qual ? `, a ${qual} graduate` : ''} looking for ${article(role)} ${role} role.`
        : `Hello, I'm ${name}, ${article(role)} ${role} with ${exp} experience${company ? ` (currently at ${company})` : ''}.`;
      const lines = [
        intro,
        skills.length ? `Key skills: ${skills.join(', ')}.` : '',
        `I'm interested in suitable openings at your organization. Please find my resume attached.`,
        notice ? notice + '.' : '',
        `Thank you!`,
        '',
        signature({ ...p, name: `– ${name}` }),
      ];
      return { subject: '', body: lines.filter((l, i) => l !== '' || i === 5).join('\n').replace(/\n{3,}/g, '\n\n') };
    }

    // ---------- Email ----------
    const subject = `Application for ${role} Position – ${expShort}${skills.length ? ' | ' + skills.slice(0, 3).join(', ') : ''} | ${name}`;
    let opening;
    let middle;
    if (fresher) {
      opening = `I am writing to apply for the ${role} position at your organization. ${qual ? `I have completed my ${qual} and ` : 'I '}am eager to start my career as ${article(role)} ${role}, where I can learn quickly and contribute to your team from day one.`;
      middle = skills.length ? `During my studies and projects, I have built practical skills in ${joinWords(skills)}.` : '';
    } else {
      opening = `I am writing to express my interest in the ${role} position at your organization. I have ${exp} hands-on experience as ${article(role)} ${role}${company ? `, currently working at ${company}` : ''}.`;
      middle = skills.length ? `My key skills include:\n${skills.map((s) => '• ' + s).join('\n')}` : '';
    }

    let body;
    if (tone === 'short') {
      body = [
        'Dear Hiring Manager,',
        '',
        `I am interested in the ${role} position at your organization. ${fresher ? `I am a fresher${qual ? ` (${qual})` : ''}` : `I have ${exp} experience`}${skills.length ? ` with skills in ${joinWords(skills)}` : ''}.`,
        notice ? notice + '.' : '',
        'Please find my resume attached. I look forward to hearing from you.',
        '',
        'Regards,',
        signature(p),
      ];
    } else if (tone === 'friendly') {
      body = [
        'Hi,',
        '',
        `I hope you are having a great day! ${opening}`,
        '',
        middle,
        middle ? '' : null,
        `I enjoy solving problems, working with a team and continuously improving my skills, and I would love to bring that energy to your company.${notice ? ' ' + notice + '.' : ''}`,
        '',
        `I have attached my resume for your reference. It would be great to connect and discuss how I can help your team.`,
        '',
        'Thanks and regards,',
        signature(p),
      ];
    } else {
      body = [
        'Dear Hiring Manager,',
        '',
        `I hope this email finds you well. ${opening}`,
        '',
        middle,
        middle ? '' : null,
        `I am confident that my skills and dedication make me a strong fit for this role, and I am keen to contribute to your team's success.${notice ? ' ' + notice + '.' : ''}`,
        '',
        'Please find my resume attached for your review. I would welcome the opportunity to discuss how I can add value to your organization.',
        '',
        'Thank you for your time and consideration.',
        '',
        'Best regards,',
        signature(p),
      ];
    }
    return { subject, body: body.filter((l) => l !== null && l !== undefined).join('\n').replace(/\n{3,}/g, '\n\n').trim() };
  }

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

  window.JobTemplate = { generate };
})();
