/* Apply by email from Job finder: one job (popup with To / subject / message / resume / when) or many
   selected jobs (bulk popup with placeholder templates and a gap between sends). Both create normal
   scheduled emails, so they show up in "Scheduled & sent". */
(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const { esc, icon, openModal, closeModal, setFieldError, clearFieldErrors, showFormMessage } = window.UI;
  const ES = () => window.ES;
  const jsonRequest = (body) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const pad = (n) => String(n).padStart(2, '0');
  const toLocalInput = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const fmtWhen = (value) => new Date(value).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  // Next round 5 minutes, one hour from now.
  function inAnHour() {
    const date = new Date(Date.now() + 3600000);
    date.setMinutes(Math.ceil(date.getMinutes() / 5) * 5, 0, 0);
    return toLocalInput(date);
  }

  // The applicant's name: saved job details first, then the account / sender name.
  function myName() {
    const profile = window.JobTemplate && window.JobTemplate.savedProfile();
    const me = ES().getMe();
    return String((profile && profile.name) || ES().sender().fromName || (me && me.user && me.user.name) || '').trim();
  }
  // Sender, time zone: same as the compose form.
  const senderFields = () => ({ ...ES().sender(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });

  // Short professional message when no job details are saved.
  function defaultBody(job, name) {
    const at = job.company ? ` at ${job.company}` : '';
    return [
      'Dear Hiring Manager,',
      '',
      `I'm writing to apply for the ${job.title || 'open'} role${at}. I've attached my resume for your review.`,
      '',
      `I'd be glad to discuss how I can contribute to your team. Thank you for your time.`,
      '',
      'Regards,',
      name,
    ].join('\n').trim();
  }
  const subjectFor = (title, name) => `Application for ${title}${name ? ` – ${name}` : ''}`.slice(0, 255);

  // "Send now" / "Schedule" segmented control inside a popup.
  function whenControl(root, onChange) {
    let mode = 'now';
    const set = (next) => {
      mode = next;
      $$('[data-when]', root).forEach((button) => { button.classList.toggle('active', button.dataset.when === mode); button.setAttribute('aria-pressed', String(button.dataset.when === mode)); });
      $('.ap-later', root).classList.toggle('hidden', mode !== 'later');
      onChange(mode);
    };
    $$('[data-when]', root).forEach((button) => button.addEventListener('click', () => set(button.dataset.when)));
    return { set, get: () => mode };
  }
  // Checks a datetime-local value. Returns an error text or ''.
  function laterProblem(value) {
    if (!value || isNaN(new Date(value))) return 'Choose a date and time.';
    if (new Date(value) - Date.now() < -60000) return 'This time is in the past.';
    return '';
  }

  // The default resume is attached unless the user removes it.
  function preselectDefault(docPicker) {
    docPicker.set([]);
    window.Docs.load().catch(() => []).then(() => docPicker.set(window.Docs.defaultId() ? [window.Docs.defaultId()] : []));
  }

  // After any application: refresh the job list (applied) and "Scheduled & sent".
  function afterApplied() {
    document.dispatchEvent(new CustomEvent('jf:applied'));
    ES().loadJobs();
  }

  // =============== one job ===============
  const modal = $('#applyModal');
  const form = $('#applyForm');
  let post = null;
  let busy = false;
  const FIELD = { to: 'apTo', cc: 'apTo', bcc: 'apTo', subject: 'apSubject', body: 'apBody', documentIds: 'apDocs', attachments: 'apDocs', sendAt: 'apWhen' };
  const docs = window.Docs.picker($('#apDocs'), { labelledBy: 'apDocsLbl', emptyText: 'No saved resume yet – upload it here.', onChange: () => setFieldError('apDocs', '') });
  const when = whenControl(form, (mode) => {
    $('#apSubmit').innerHTML = mode === 'now' ? `${icon('send')} Send now` : `${icon('calendar')} Schedule`;
    setFieldError('apWhen', '');
  });

  // Same local-part rule as AUTOMATIC_LOCAL in src/lib/hrEmail.js.
  const AUTOMATIC_SENDER = /(no-?reply|do-?not-?reply|donotreply|alerts?|notifications?|notify|mailer-daemon|postmaster|bounces?|newsletter|updates?)/i;

  // Shows where the To address came from, or asks for one; offers "save as HR contact" for a typed address.
  function renderToHint() {
    const typed = $('#apTo').value.trim().toLowerCase();
    const known = String(post.hrEmail || '').toLowerCase();
    const source = window.HrContacts.sourceOf(post.hrEmailSource);
    const hint = $('#apToHint');
    if (known && typed === known && source) {
      hint.innerHTML = `${icon('info')}<span>HR email ${esc(source.hint)}.</span>`;
    } else if (!known && !typed) {
      hint.innerHTML = `${icon('alert')}<span>No HR email known for ${esc(post.company || 'this company')}. Enter it from the job post or the company's careers page.</span>`;
    } else {
      hint.innerHTML = '';
    }
    hint.classList.toggle('hidden', !hint.innerHTML);
    // Only a new, typed address can be saved, and only when the job names a company. No-reply / alert senders are
    // never saved (the server refuses them, and also portal addresses).
    $('#apSaveRow').classList.toggle('hidden', !post.company || !typed || typed === known || AUTOMATIC_SENDER.test(typed.split('@')[0]));
  }

  // options.subject / options.body replace the generated texts (e.g. a follow-up email from the Tracker).
  function openOne(job, options = {}) {
    post = job;
    form.reset();
    clearFieldErrors(form);
    showFormMessage($('#apMsg'), '');
    const name = myName();
    const target = { title: job.title || '', company: job.company || '' };
    const generated = window.JobTemplate && window.JobTemplate.forJob(target);
    $('#apJob').innerHTML = `${icon('briefcase')}<div><b>${esc(job.title || 'Job')}</b><span class="muted">${esc([job.company, job.location].filter(Boolean).join(' · '))}</span></div>`;
    $('#apTo').value = job.hrEmail || '';
    $('#apSubject').value = options.subject || subjectFor(job.title || 'the open role', name);
    $('#apBody').value = options.body || (generated ? generated.body : defaultBody(job, name));
    $('#apBodyNote').textContent = options.body ? 'Edit freely before sending.' : generated ? 'Written from your saved job details – edit freely.' : 'Tip: fill the "Job application template" box on the form once to get a fuller message here.';
    $('#apSaveContact').checked = true;
    $('#apSendAt').value = inAnHour();
    when.set('now');
    renderToHint();
    preselectDefault(docs);
    openModal(modal, { beforeClose: () => !busy });
    if (!job.hrEmail) setTimeout(() => $('#apTo').focus(), 60);
  }
  $('#apTo').addEventListener('input', () => { setFieldError('apTo', ''); renderToHint(); });
  $('#apSubject').addEventListener('input', () => setFieldError('apSubject', ''));
  $('#apBody').addEventListener('input', () => setFieldError('apBody', ''));
  $('#apSendAt').addEventListener('input', () => setFieldError('apWhen', ''));

  // Local checks before the request; returns true when the form can be sent.
  function checkOne() {
    const problems = [];
    const to = $('#apTo').value.trim();
    if (!to) problems.push(['apTo', 'Enter the HR email address.']);
    else if (!ES().isValidEmail(to.toLowerCase())) problems.push(['apTo', 'This email address does not look right.']);
    if (!$('#apSubject').value.trim()) problems.push(['apSubject', 'Subject is required.']);
    if (!$('#apBody').value.trim()) problems.push(['apBody', 'Message is required.']);
    if (when.get() === 'later') { const problem = laterProblem($('#apSendAt').value); if (problem) problems.push(['apWhen', problem]); }
    problems.forEach(([field, text]) => setFieldError(field, text));
    if (problems.length) $(`#f-${problems[0][0]} input, #f-${problems[0][0]} textarea`)?.focus();
    return !problems.length;
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy || !post) return;
    clearFieldErrors(form);
    showFormMessage($('#apMsg'), '');
    if (!checkOne()) return;
    const to = $('#apTo').value.trim().toLowerCase();
    const payload = {
      to, subject: $('#apSubject').value.trim(), body: $('#apBody').value, isHtml: false,
      documentIds: docs.get(), ...senderFields(),
      ...(when.get() === 'later' ? { sendAt: new Date($('#apSendAt').value).toISOString() } : {}),
    };
    const saveContact = !$('#apSaveRow').classList.contains('hidden') && $('#apSaveContact').checked;
    const button = $('#apSubmit');
    busy = true;
    button.disabled = true;
    try {
      const job = await ES().api(`/api/jobfinder/posts/${encodeURIComponent(post.id)}/apply`, jsonRequest(payload));
      if (saveContact) await window.HrContacts.save(post.company, to).catch((err) => ES().toast(`Application sent, but the contact was not saved: ${err.message}`, 'warn'));
      const files = (job.attachments || []).length;
      ES().toast(`${when.get() === 'now' ? 'Sending your application' : `Application scheduled for ${fmtWhen(job.sendAt)}`} to ${to}${files ? ` with ${files} attachment${files === 1 ? '' : 's'}` : ''}.`);
      busy = false;
      closeModal(modal, true);
      afterApplied();
    } catch (err) {
      const field = err.data && FIELD[err.data.field];
      if (field) {
        setFieldError(field, err.message);
        $(`#f-${field}`).scrollIntoView({ block: 'nearest' });
      } else showFormMessage($('#apMsg'), err.message);
    } finally {
      busy = false;
      button.disabled = false;
    }
  });

  // =============== many jobs ===============
  const bulkModal = $('#bulkApplyModal');
  const bulkForm = $('#bulkForm');
  let bulkPosts = [];
  let bulkBusy = false;
  const BULK_FIELD = { subject: 'bkSubject', body: 'bkBody', documentIds: 'bkDocs', attachments: 'bkDocs', startAt: 'bkWhen', sendAt: 'bkWhen', gapMinutes: 'bkGap' };
  const bulkDocs = window.Docs.picker($('#bkDocs'), { labelledBy: 'bkDocsLbl', emptyText: 'No saved resume yet – upload it here.', onChange: () => setFieldError('bkDocs', '') });
  const bulkWhen = whenControl(bulkForm, () => { setFieldError('bkWhen', ''); renderBulkPlan(); });

  // "12 jobs · 9 have an HR email · 3 will be skipped" + the time span of the sends.
  function renderBulkPlan() {
    // The server skips jobs already applied to (or further in the tracker): count them apart.
    const applied = bulkPosts.filter((job) => window.JobFinder.TRACKED.includes(job.status)).length;
    const withEmail = bulkPosts.filter((job) => job.hrEmail && !window.JobFinder.TRACKED.includes(job.status)).length;
    const noEmail = bulkPosts.length - applied - withEmail;
    const gap = Math.min(Math.max(parseInt($('#bkGap').value, 10) || 3, 1), 60);
    const minutes = Math.max(0, withEmail - 1) * gap;
    const skips = [
      noEmail ? `${noEmail} without one will be skipped${withEmail ? '' : ' – add HR emails in Job finder → HR contacts first'}` : '',
      applied ? `${applied} already applied will be skipped` : '',
    ].filter(Boolean).map((text) => ` · <span class="warn-text">${text}</span>`).join('');
    $('#bkPlan').innerHTML = `${icon('info')}<span><b>${bulkPosts.length}</b> job${bulkPosts.length === 1 ? '' : 's'} selected · <b>${withEmail}</b> to send${skips}${withEmail > 1 ? ` · one email every ${gap} min (about ${minutes} min in all)` : ''}.</span>`;
    $('#bkSubmit').disabled = bulkBusy || !withEmail;
  }

  function openBulk(posts) {
    bulkPosts = posts.slice(0, 50);
    bulkForm.reset();
    clearFieldErrors(bulkForm);
    showFormMessage($('#bkMsg'), '');
    $('#bkResult').classList.add('hidden');
    ['#bkFields', '#bkPlan', '#bkCancel'].forEach((selector) => $(selector).classList.remove('hidden'));
    $('#bkSubmit').classList.remove('hidden');
    $('#bkDone').classList.add('hidden');
    $('#bkTitleText').textContent = `Apply to ${bulkPosts.length} job${bulkPosts.length === 1 ? '' : 's'}`;
    const generated = window.JobTemplate && window.JobTemplate.forJob({ title: '{title}', company: '{company}' });
    $('#bkSubject').value = 'Application for {title} – {name}';
    $('#bkBody').value = generated ? generated.body : defaultBody({ title: '{title}', company: '{company}' }, '{name}');
    $('#bkGap').value = String(DEFAULT_GAP);
    $('#bkStartAt').value = inAnHour();
    bulkWhen.set('now');
    preselectDefault(bulkDocs);
    renderBulkPlan();
    openModal(bulkModal, { beforeClose: () => !bulkBusy });
  }
  $('#bkGap').addEventListener('input', () => { setFieldError('bkGap', ''); renderBulkPlan(); });
  $('#bkSubject').addEventListener('input', () => setFieldError('bkSubject', ''));
  $('#bkBody').addEventListener('input', () => setFieldError('bkBody', ''));
  $('#bkStartAt').addEventListener('input', () => setFieldError('bkWhen', ''));

  // Placeholder chips insert their text where the cursor was in the subject or message.
  let lastBox = $('#bkBody');
  [$('#bkSubject'), $('#bkBody')].forEach((box) => box.addEventListener('focus', () => { lastBox = box; }));
  $('#bkPlaceholders').addEventListener('click', (event) => {
    const chip = event.target.closest('[data-ph]');
    if (!chip) return;
    const text = chip.dataset.ph;
    const start = lastBox.selectionStart ?? lastBox.value.length;
    const end = lastBox.selectionEnd ?? lastBox.value.length;
    lastBox.setRangeText(text, start, end, 'end');
    lastBox.focus();
    lastBox.dispatchEvent(new Event('input'));
  });

  // Minutes between emails; an empty box means the default, like on the server.
  const DEFAULT_GAP = 3;
  const gapValue = () => ($('#bkGap').value.trim() === '' ? DEFAULT_GAP : Number($('#bkGap').value));

  function checkBulk() {
    const problems = [];
    if (!$('#bkSubject').value.trim()) problems.push(['bkSubject', 'Subject is required.']);
    if (!$('#bkBody').value.trim()) problems.push(['bkBody', 'Message is required.']);
    const gap = gapValue();
    if (!Number.isInteger(gap) || gap < 1 || gap > 60) problems.push(['bkGap', 'Use 1 to 60 minutes.']);
    if (bulkWhen.get() === 'later') { const problem = laterProblem($('#bkStartAt').value); if (problem) problems.push(['bkWhen', problem]); }
    problems.forEach(([field, text]) => setFieldError(field, text));
    if (problems.length) $(`#f-${problems[0][0]} input, #f-${problems[0][0]} textarea`)?.focus();
    return !problems.length;
  }

  // After sending: the skipped jobs with their reasons stay on screen.
  function showSkipped(skipped) {
    const byId = new Map(bulkPosts.map((job) => [job.id, job]));
    $('#bkSkipped').innerHTML = skipped.map((item) => {
      const job = byId.get(item.id) || {};
      return `<li>${icon('alert')}<div><b>${esc(job.title || 'Job')}</b>${job.company ? ` <span class="muted">· ${esc(job.company)}</span>` : ''}<div class="small">${esc(item.reason)}</div></div></li>`;
    }).join('');
    ['#bkFields', '#bkPlan', '#bkCancel'].forEach((selector) => $(selector).classList.add('hidden'));
    $('#bkResult').classList.remove('hidden');
    $('#bkSubmit').classList.add('hidden');
    $('#bkDone').classList.remove('hidden');
    $('#bkDone').focus();
  }

  bulkForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (bulkBusy || !bulkPosts.length) return;
    clearFieldErrors(bulkForm);
    showFormMessage($('#bkMsg'), '');
    if (!checkBulk()) return;
    const payload = {
      postIds: bulkPosts.map((job) => job.id),
      subjectTemplate: $('#bkSubject').value.trim(), bodyTemplate: $('#bkBody').value, isHtml: false,
      documentIds: bulkDocs.get(), gapMinutes: gapValue(), applicantName: myName(), ...senderFields(),
      ...(bulkWhen.get() === 'later' ? { startAt: new Date($('#bkStartAt').value).toISOString() } : {}),
    };
    const button = $('#bkSubmit');
    bulkBusy = true;
    button.disabled = true;
    button.innerHTML = `${icon('send')} Sending…`;
    try {
      const result = await ES().api('/api/jobfinder/apply-bulk', jsonRequest(payload));
      const skipped = result.skipped || [];
      ES().toast(`${result.created} application${result.created === 1 ? '' : 's'} scheduled, ${skipped.length} skipped.`, result.created ? (skipped.length ? 'warn' : 'ok') : 'err', 7000);
      bulkBusy = false;
      if (skipped.length) {
        $('#bkResultText').textContent = `${result.created} application${result.created === 1 ? '' : 's'} scheduled. These ${skipped.length} job${skipped.length === 1 ? ' was' : 's were'} skipped:`;
        showSkipped(skipped);
      } else closeModal(bulkModal, true);
      if (result.created) afterApplied();
    } catch (err) {
      const field = err.data && BULK_FIELD[err.data.field];
      if (field) {
        setFieldError(field, err.message);
        $(`#f-${field}`).scrollIntoView({ block: 'nearest' });
      } else showFormMessage($('#bkMsg'), err.message);
    } finally {
      bulkBusy = false;
      button.innerHTML = `${icon('send')} Send applications`;
      renderBulkPlan();
    }
  });

  window.JobApply = { openOne, openBulk, myName, MAX_BULK: 50 };
})();
