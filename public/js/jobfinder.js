/* Job finder: jobs from the user's portal alert emails, scored against their profile, plus its setup. */
(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const { esc, icon, openModal, setFieldError, clearFieldErrors, showFormMessage, formatDate, debounce } = window.UI;
  const ES = () => window.ES;
  const jsonRequest = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  const modal = $('#jobFinderModal');
  const setupForm = $('#jfSetupPane');
  const state = { status: 'all', portal: '', search: '', strong: false, page: 1, pages: 1 };
  let settings = null;
  let listRequest = 0;

  // ---------- tabs ----------
  function showTab(tab) {
    $$('[data-jf-tab]').forEach((b) => b.classList.toggle('active', b.dataset.jfTab === tab));
    $('#jfJobsPane').classList.toggle('hidden', tab !== 'jobs');
    setupForm.classList.toggle('hidden', tab !== 'setup');
  }
  $$('[data-jf-tab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.jfTab)));

  async function open() {
    openModal(modal);
    showTab('jobs');
    try {
      settings = await ES().api('/api/jobfinder/settings');
    } catch (err) {
      $('#jfList').innerHTML = `<div class="empty">${icon('alert')}${esc(err.message)}</div>`;
      return;
    }
    fillSetup();
    renderStatus();
    if (!settings.gmail || !settings.keywords.length) { showTab('setup'); return; }
    loadPosts();
  }
  $('#jobFinderBtn').addEventListener('click', open);

  // ---------- status line ----------
  function renderStatus() {
    const box = $('#jfStatus');
    if (!settings) return;
    const parts = [];
    if (!settings.enabled) parts.push(`<span class="tag off">Off</span> Automatic checks are off – turn them on in <a href="#" data-goto-setup>Setup</a>.`);
    else parts.push(`<span class="tag ok">On</span> Checks <b>${esc(settings.gmail)}</b> every hour.`);
    if (settings.lastCheckAt) parts.push(`Last checked ${esc(formatDate(settings.lastCheckAt))}.`);
    box.innerHTML = parts.join(' ') + (settings.lastError ? `<div class="jf-error">${icon('alert')}<span>${esc(settings.lastError)}</span></div>` : '');
    $('#jobFinderDot').classList.toggle('hidden', !settings.lastError);
  }
  $('#jfStatus').addEventListener('click', (e) => { if (e.target.closest('[data-goto-setup]')) { e.preventDefault(); showTab('setup'); } });

  // ---------- job list ----------
  const PORTAL_LABEL = { naukri: 'Naukri', linkedin: 'LinkedIn', indeed: 'Indeed', foundit: 'Foundit' };
  const scoreClass = (score) => (score >= 70 ? 'high' : score >= 40 ? 'mid' : 'low');

  async function loadPosts() {
    const id = ++listRequest;
    const query = new URLSearchParams({ status: state.status, portal: state.portal, search: state.search, minScore: state.strong ? '70' : '0', page: String(state.page), pageSize: '20' });
    $('#jfList').innerHTML = '<div class="empty">Loading…</div>';
    try {
      const data = await ES().api(`/api/jobfinder/posts?${query}`);
      if (id !== listRequest) return;
      state.pages = data.pages;
      renderPosts(data);
    } catch (err) {
      if (id === listRequest) $('#jfList').innerHTML = `<div class="empty">${icon('alert')}${esc(err.message)}</div>`;
    }
  }

  function renderPosts(data) {
    const c = data.counts || {};
    $('#jfInfo').textContent = `${data.total} job${data.total === 1 ? '' : 's'} · new ${c.new || 0} · applied ${c.applied || 0} · replied ${c.replied || 0}`;
    $('#jfPage').textContent = `Page ${data.page} of ${data.pages}`;
    $('#jfPrev').disabled = data.page <= 1;
    $('#jfNext').disabled = data.page >= data.pages;
    if (!data.items.length) {
      const first = !settings.lastCheckAt;
      $('#jfList').innerHTML = `<div class="empty">${icon('briefcase')}${first ? 'No jobs yet. Press <b>Check now</b> to read your job alerts.' : 'No jobs match these filters.'}</div>`;
      return;
    }
    $('#jfList').innerHTML = data.items.map((job) => `
      <article class="jf-job ${job.status}" data-id="${esc(job.id)}">
        <div class="jf-score ${scoreClass(job.score)}" data-tip="${esc((job.reasons || []).join(' · ') || 'No keyword in the title')}"><b>${Number(job.score) || 0}</b><span>%</span></div>
        <div class="jf-main">
          <a class="jf-title" href="${esc(job.url)}" target="_blank" rel="noopener" data-open="${esc(job.id)}">${esc(job.title)}</a>
          <div class="jf-meta">${esc(job.company || '')}${job.location ? ` · ${esc(job.location)}` : ''}${job.experience ? ` · ${esc(job.experience)}` : ''}</div>
          <div class="jf-tags">
            <span class="tag portal">${esc(PORTAL_LABEL[job.portal] || job.portal)}</span>
            ${job.salary ? `<span class="tag money">${esc(job.salary)}</span>` : ''}
            ${(job.tags || []).map((t) => `<span class="tag ${/easy/i.test(t) ? 'ok' : 'off'}">${esc(t)}</span>`).join('')}
            ${job.status !== 'new' ? `<span class="tag state-${esc(job.status)}">${esc(job.status)}</span>` : ''}
            <span class="muted small">${esc(formatDate(job.receivedAt))}</span>
          </div>
          ${job.matched && job.matched.length ? `<div class="jf-why">${icon('check')}Matches: ${esc(job.matched.join(', '))}</div>` : ''}
          ${job.scam ? `<div class="jf-scam">${icon('alert')}${esc(job.scam)}</div>` : ''}
        </div>
        <div class="jf-actions">
          <a class="btn primary sm" href="${esc(job.url)}" target="_blank" rel="noopener" data-open="${esc(job.id)}">${icon('external')}Open &amp; apply</a>
          ${job.status === 'applied' || job.status === 'replied'
    ? `<button type="button" class="btn ghost sm" data-status="new">Undo applied</button>`
    : `<button type="button" class="btn ghost sm" data-status="applied">${icon('check')}Mark applied</button>`}
          <button type="button" class="btn ghost sm" data-email>${icon('mail')}Email HR</button>
          ${job.status === 'ignored' ? '<button type="button" class="btn ghost sm" data-status="new">Restore</button>' : '<button type="button" class="act" data-status="ignored">Ignore</button>'}
        </div>
      </article>`).join('');
  }

  async function setStatus(id, status) {
    try {
      await ES().api(`/api/jobfinder/posts/${encodeURIComponent(id)}`, jsonRequest('PATCH', { status }));
      ES().toast(status === 'applied' ? 'Marked as applied.' : status === 'ignored' ? 'Job hidden.' : 'Updated.');
      loadPosts();
    } catch (err) {
      ES().toast(err.message, 'err');
    }
  }

  // "Email HR": fill the compose form with a subject for this job and close the finder.
  function emailHr(card) {
    const me = ES().getMe();
    const title = card.querySelector('.jf-title').textContent.trim();
    const company = (card.querySelector('.jf-meta').textContent.split(' · ')[0] || '').trim();
    const name = me && me.user ? me.user.name : '';
    const subject = $('#subject');
    subject.value = `Application for ${title}${name ? ` – ${name}` : ''}`.slice(0, 255);
    subject.dispatchEvent(new Event('input', { bubbles: true }));
    window.UI.closeModal(modal, true);
    $('#to-input').focus();
    ES().toast(`Subject filled for ${company || 'this job'}. Add the HR email in To, attach your resume and schedule.`, 'ok', 7000);
  }

  $('#jfList').addEventListener('click', (e) => {
    const card = e.target.closest('.jf-job');
    if (!card) return;
    const statusBtn = e.target.closest('[data-status]');
    if (statusBtn) { setStatus(card.dataset.id, statusBtn.dataset.status); return; }
    if (e.target.closest('[data-email]')) { emailHr(card); return; }
    if (e.target.closest('[data-open]') && !card.classList.contains('applied')) {
      // after opening the portal, offer a one-tap "mark applied"
      setTimeout(() => {
        if (card.querySelector('.jf-ask')) return;
        card.querySelector('.jf-main').insertAdjacentHTML('beforeend', '<div class="jf-ask">Did you apply? <button type="button" class="btn primary xs" data-status="applied">Yes, mark applied</button></div>');
      }, 800);
    }
  });
  $('#jfSearch').addEventListener('input', debounce((e) => { state.search = e.target.value.trim(); state.page = 1; loadPosts(); }, 300));
  $('#jfFilter').addEventListener('change', (e) => { state.status = e.target.value; state.page = 1; loadPosts(); });
  $('#jfPortal').addEventListener('change', (e) => { state.portal = e.target.value; state.page = 1; loadPosts(); });
  $('#jfStrong').addEventListener('change', (e) => { state.strong = e.target.checked; state.page = 1; loadPosts(); });
  $('#jfPrev').addEventListener('click', () => { if (state.page > 1) { state.page -= 1; loadPosts(); } });
  $('#jfNext').addEventListener('click', () => { if (state.page < state.pages) { state.page += 1; loadPosts(); } });

  $('#jfCheckNow').addEventListener('click', async (e) => {
    const button = e.currentTarget;
    button.disabled = true;
    button.innerHTML = `${icon('refresh')} Checking…`;
    try {
      const r = await ES().api('/api/jobfinder/check', { method: 'POST' });
      ES().toast(r.alerts ? `Read ${r.alerts} alert email${r.alerts === 1 ? '' : 's'}: ${r.added} new job${r.added === 1 ? '' : 's'}${r.replies ? `, ${r.replies} repl${r.replies === 1 ? 'y' : 'ies'}` : ''}.` : 'No new job alerts since the last check.');
    } catch (err) {
      ES().toast(err.message, 'err', 8000);
    } finally {
      button.disabled = false;
      button.innerHTML = `${icon('refresh')} Check now`;
      settings = await ES().api('/api/jobfinder/settings').catch(() => settings);
      renderStatus();
      state.page = 1;
      loadPosts();
    }
  });

  // ---------- setup ----------
  const listText = (list) => (list || []).join(', ');
  function fillSetup() {
    $('#jfEnabled').checked = !!settings.enabled;
    $('#jfGmail').value = settings.gmail || '';
    $('#jfPassword').value = '';
    $('#jfPassword').placeholder = settings.hasPassword ? 'Saved – leave empty to keep' : '16 letters';
    $('#jfKeywords').value = listText(settings.keywords);
    $('#jfCities').value = listText(settings.cities);
    $('#jfExclude').value = listText(settings.exclude);
    $('#jfYears').value = settings.experienceYears ?? '';
    $('#jfReportTime').value = settings.reportTime || '09:00';
    $('#jfReportVia').value = settings.reportVia || 'whatsapp';
    $('#jfRemote').checked = settings.remoteOk !== false;
    $('#jfResumeName').textContent = settings.resumeName ? `Last used: ${settings.resumeName}` : '';
  }
  const formValues = () => ({
    enabled: $('#jfEnabled').checked, gmail: $('#jfGmail').value.trim(), password: $('#jfPassword').value,
    keywords: $('#jfKeywords').value, cities: $('#jfCities').value, exclude: $('#jfExclude').value,
    experienceYears: $('#jfYears').value, reportTime: $('#jfReportTime').value, reportVia: $('#jfReportVia').value, remoteOk: $('#jfRemote').checked,
  });
  const FIELD_OF = [[/gmail address/i, 'jfGmail'], [/app password|16 letters|gmail login/i, 'jfPassword'], [/keyword/i, 'jfKeywords'], [/experience/i, 'jfYears']];
  function showSetupError(message) {
    const field = (FIELD_OF.find(([re]) => re.test(message)) || [])[1];
    if (field) { setFieldError(field, message); showFormMessage($('#jfSetupMsg'), ''); } else showFormMessage($('#jfSetupMsg'), message);
  }

  setupForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearFieldErrors(setupForm);
    showFormMessage($('#jfSetupMsg'), '');
    const button = $('#jfSave');
    button.disabled = true;
    try {
      settings = await ES().api('/api/jobfinder/settings', jsonRequest('PUT', formValues()));
      fillSetup();
      renderStatus();
      ES().toast('Job finder settings saved.');
      if (settings.enabled && !settings.lastCheckAt) { showTab('jobs'); $('#jfCheckNow').click(); } else { showTab('jobs'); loadPosts(); }
    } catch (err) {
      showSetupError(err.message);
    } finally {
      button.disabled = false;
    }
  });

  $('#jfTest').addEventListener('click', async (e) => {
    const button = e.currentTarget;
    clearFieldErrors(setupForm);
    showFormMessage($('#jfSetupMsg'), 'Connecting to Gmail…', 'ok');
    button.disabled = true;
    try {
      const r = await ES().api('/api/jobfinder/test', jsonRequest('POST', formValues()));
      showFormMessage($('#jfSetupMsg'), r.message, 'ok');
    } catch (err) {
      showSetupError(err.message);
    } finally {
      button.disabled = false;
    }
  });

  $('#jfResume').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const form = new FormData();
    form.append('resume', file);
    $('#jfResumeName').textContent = 'Reading your resume…';
    try {
      const r = await ES().api('/api/jobfinder/resume', { method: 'POST', body: form });
      const current = $('#jfKeywords').value.split(',').map((k) => k.trim().toLowerCase()).filter(Boolean);
      const merged = [...new Set([...current, ...r.keywords])];
      $('#jfKeywords').value = merged.join(', ');
      $('#jfResumeName').textContent = r.found ? `${r.name}: added ${r.found} skills – check the list and press Save.` : `${r.name}: no known skills found – type your roles and skills.`;
    } catch (err) {
      $('#jfResumeName').textContent = err.message;
    } finally {
      e.target.value = '';
    }
  });
})();
