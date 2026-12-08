/* Job finder: jobs from the user's portal alert emails, scored against their profile, plus its setup.
   The Tracker (js/tracker.js) and Stats (js/jobstats.js) tabs use the helpers exported at the end. */
(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const { esc, icon, openModal, setFieldError, clearFieldErrors, showFormMessage, formatDate, debounce } = window.UI;
  const ES = () => window.ES;
  const jsonRequest = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  const modal = $('#jobFinderModal');
  const setupForm = $('#jfSetupPane');
  const DEFAULT_STATE = { view: 'all', status: 'all', portal: '', search: '', strong: false, sort: 'score', minSalary: '', page: 1, pages: 1 };
  const state = { ...DEFAULT_STATE };
  const PANES = { jobs: '#jfJobsPane', tracker: '#jfTrackerPane', stats: '#jfStatsPane', setup: '#jfSetupPane', hr: '#jfHrPane' };
  const MAX_BULK_STATUS = 100;
  let settings = null;
  let currentTab = 'jobs';
  let listRequest = 0;
  let listViewed = false; // the list was shown since the last POST /seen
  let pageItems = new Map(); // id -> job on the page shown now
  const selected = new Map(); // id -> job ticked for bulk actions (kept across pages)

  // ---------- shared helpers (also used by tracker.js) ----------
  const PORTAL_LABEL = { naukri: 'Naukri', linkedin: 'LinkedIn', indeed: 'Indeed', foundit: 'Foundit' };
  const portalName = (portal) => PORTAL_LABEL[portal] || String(portal || '');
  const safeUrl = (url) => (/^https?:\/\//i.test(String(url || '')) ? url : '#');
  const scoreClass = (score) => (score >= 70 ? 'high' : score >= 40 ? 'mid' : 'low');
  const STATUS_LABEL = { new: 'New', applied: 'Applied', replied: 'Replied', interview: 'Interview', offer: 'Offer', rejected: 'Rejected', ignored: 'Ignored' };
  const TRACKED = ['applied', 'replied', 'interview', 'offer', 'rejected'];
  // Jobs past "applied" are managed in the Tracker: the Jobs list must not mark them applied, ignore or reset them.
  const isTracked = (job) => !!job && ['replied', 'interview', 'offer', 'rejected'].includes(job.status);
  // 3.4 -> "3.4", 6 -> "6"
  const lpaNumber = (value) => String(Math.round(Number(value) * 10) / 10);
  // { min: 3.4, max: 6.5 } -> "₹3.4–6.5 LPA"
  function formatLpa(range) {
    if (!range) return '';
    const min = Number.isFinite(range.min) ? range.min : null;
    const max = Number.isFinite(range.max) ? range.max : null;
    if (min === null && max === null) return '';
    if (min !== null && max !== null && min !== max) return `₹${lpaNumber(min)}–${lpaNumber(max)} LPA`;
    if (min === null) return `Up to ₹${lpaNumber(max)} LPA`;
    return `₹${lpaNumber(min)}${max === null ? '+' : ''} LPA`;
  }
  async function patchPost(id, fields) {
    return ES().api(`/api/jobfinder/posts/${encodeURIComponent(id)}`, jsonRequest('PATCH', fields));
  }

  // ---------- tabs ----------
  function showTab(tab) {
    if (currentTab === 'jobs' && tab !== 'jobs') markSeen();
    currentTab = tab;
    $$('[data-jf-tab]').forEach((b) => { b.classList.toggle('active', b.dataset.jfTab === tab); b.setAttribute('aria-selected', String(b.dataset.jfTab === tab)); });
    Object.entries(PANES).forEach(([name, selector]) => $(selector).classList.toggle('hidden', name !== tab));
    closeKeysHelp();
    document.dispatchEvent(new CustomEvent('jf:tab', { detail: tab }));
  }
  $$('[data-jf-tab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.jfTab)));

  // "New" badges reset on the next visit once the user has seen the list.
  function markSeen() {
    if (!listViewed) return;
    listViewed = false;
    ES().api('/api/jobfinder/seen', { method: 'POST' }).catch(() => { /* badges simply stay until next time */ });
  }

  async function open() {
    openModal(modal, { beforeClose: () => { markSeen(); closeKeysHelp(); return true; } });
    showTab('jobs');
    try {
      settings = await ES().api('/api/jobfinder/settings');
    } catch (err) {
      $('#jfList').innerHTML = `<div class="empty">${icon('alert')}${esc(err.message)}</div>`;
      return;
    }
    fillSetup();
    renderStatus();
    if (!settings.gmail || !(settings.keywords || []).length) {
      // Not set up yet: the Jobs tab says so instead of staying blank.
      listRequest += 1;
      pageItems = new Map();
      renderSelection();
      $('#jfInfo').textContent = '';
      $('#jfPager').classList.add('hidden');
      $('#jfNewCount').classList.add('hidden');
      $('#jfList').innerHTML = `<div class="empty">${icon('briefcase')}<span>Add your Gmail address and keywords in <a href="#" data-goto-setup>Setup</a> to see matching jobs here.</span></div>`;
      showTab('setup');
      return;
    }
    loadPosts();
  }
  $('#jobFinderBtn').addEventListener('click', open);
  // Signed out: forget the previous account's settings and jobs.
  document.addEventListener('es:logout', () => {
    settings = null;
    listRequest += 1;
    listViewed = false;
    pageItems = new Map();
    selected.clear();
    focusIndex = -1;
    // The next account starts with clean filters, search and page.
    Object.assign(state, DEFAULT_STATE);
    $('#jfSearch').value = '';
    $('#jfFilter').value = 'all';
    $('#jfPortal').value = '';
    $('#jfSort').value = 'score';
    $('#jfMinSalary').value = '';
    $('#jfStrong').checked = false;
    $$('[data-jf-view]').forEach((b) => { b.classList.toggle('active', b.dataset.jfView === 'all'); b.setAttribute('aria-pressed', String(b.dataset.jfView === 'all')); });
    $('#jfFilters').classList.remove('hidden');
    $('#jfInfo').textContent = '';
    renderSelection();
    $('#jfList').innerHTML = '';
    $('#jfStatus').innerHTML = '';
    $('#jfNewCount').classList.add('hidden');
    $('#jobFinderDot').classList.add('hidden');
  });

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
  function listQuery() {
    if (state.view === 'top') return new URLSearchParams({ view: 'top', search: state.search, page: '1', pageSize: '10' });
    const query = new URLSearchParams({
      status: state.status, portal: state.portal, search: state.search, minScore: state.strong ? '70' : '0',
      sort: state.sort, page: String(state.page), pageSize: '20',
    });
    if (state.minSalary !== '') query.set('minSalaryLpa', state.minSalary);
    return query;
  }

  async function loadPosts() {
    const id = ++listRequest;
    $('#jfList').innerHTML = '<div class="empty">Loading…</div>';
    try {
      const data = await ES().api(`/api/jobfinder/posts?${listQuery()}`);
      if (id !== listRequest) return;
      // An action emptied the last page (e.g. ignored all its jobs): show the new last page instead.
      if (!data.items.length && data.page > 1 && data.page > (data.pages || 1)) {
        state.page = data.pages || 1;
        loadPosts();
        return;
      }
      state.pages = data.pages || 1;
      listViewed = true;
      renderPosts(data);
    } catch (err) {
      if (id === listRequest) $('#jfList').innerHTML = `<div class="empty">${icon('alert')}${esc(err.message)}</div>`;
    }
  }

  function renderNewCount(data) {
    const items = data.items || [];
    // The server may send a total; otherwise count the "New" badges on this page.
    const count = Number.isFinite(data.newCount) ? data.newCount : items.filter((job) => job.isNew).length;
    const box = $('#jfNewCount');
    box.classList.toggle('hidden', !count);
    box.innerHTML = count ? `<span class="jf-new-dot" aria-hidden="true"></span><b>${count} new</b>&nbsp;since your last visit` : '';
  }

  function emptyText(counts) {
    if (state.view === 'top') return 'No strong new jobs in the last 24 hours. Switch to <b>All jobs</b> to see everything.';
    // counts cover all of the user's jobs (no filters): any job at all means the filters hide them.
    const first = !settings.lastCheckAt && !Object.values(counts).some(Boolean);
    return first ? 'No jobs yet. Press <b>Check now</b> to read your job alerts.' : 'No jobs match these filters.';
  }

  function renderPosts(data) {
    const c = data.counts || {};
    const top = state.view === 'top';
    $('#jfInfo').textContent = top
      ? `${data.items.length} best new job${data.items.length === 1 ? '' : 's'} from the last day`
      : `${data.total} job${data.total === 1 ? '' : 's'} · new ${c.new || 0} · applied ${c.applied || 0} · replied ${c.replied || 0}${c.interview ? ` · interview ${c.interview}` : ''}${c.offer ? ` · offer ${c.offer}` : ''}${c.rejected ? ` · rejected ${c.rejected}` : ''}`;
    $('#jfPage').textContent = `Page ${data.page} of ${data.pages}`;
    $('#jfPrev').disabled = data.page <= 1;
    $('#jfNext').disabled = data.page >= data.pages;
    $('#jfPager').classList.toggle('hidden', top);
    renderNewCount(data);
    pageItems = new Map(data.items.map((job) => [job.id, job]));
    if (!data.items.length) {
      focusIndex = -1;
      renderSelection();
      $('#jfList').innerHTML = `<div class="empty">${icon('briefcase')}${emptyText(c)}</div>`;
      return;
    }
    $('#jfList').innerHTML = data.items.map(jobCard).join('');
    renderSelection();
    if (focusIndex >= 0) focusCard(Math.min(focusIndex, data.items.length - 1), { announce: false });
  }

  function jobCard(job) {
    const lpa = formatLpa(job.salaryLpa);
    const salaryChip = lpa
      ? `<span class="tag money"${job.salary ? ` data-tip="${esc(job.salary)}"` : ''}>${esc(lpa)}</span>`
      : job.salary ? `<span class="tag money">${esc(job.salary)}</span>` : '';
    const also = (job.alsoOn || []).filter((entry) => entry && entry.portal && safeUrl(entry.url) !== '#');
    const tracked = isTracked(job);
    return `
      <article class="jf-job ${esc(job.status)}${selected.has(job.id) ? ' picked' : ''}" data-id="${esc(job.id)}" tabindex="-1" aria-label="${esc(job.title)}${job.company ? ` at ${esc(job.company)}` : ''}">
        <div class="jf-lead">
          <label class="jf-pick" data-tip="Select for bulk actions"><input type="checkbox" data-pick ${selected.has(job.id) ? 'checked' : ''} aria-label="Select ${esc(job.title)}" /></label>
          <div class="jf-score ${scoreClass(job.score)}" data-tip="${esc((job.reasons || []).join(' · ') || 'No keyword in the title')}"><b>${Number(job.score) || 0}</b><span>%</span></div>
        </div>
        <div class="jf-main">
          ${job.isNew ? '<span class="tag new">New</span> ' : ''}<a class="jf-title" href="${esc(safeUrl(job.url))}" target="_blank" rel="noopener" data-open="${esc(job.id)}">${esc(job.title)}</a>
          <div class="jf-meta">${esc(job.company || '')}${job.location ? ` · ${esc(job.location)}` : ''}${job.experience ? ` · ${esc(job.experience)}` : ''}</div>
          <div class="jf-tags">
            <span class="tag portal">${esc(portalName(job.portal))}</span>
            ${salaryChip}
            ${job.seniority ? `<span class="tag level">${esc(job.seniority)}</span>` : ''}
            ${(job.tags || []).map((t) => `<span class="tag ${/easy/i.test(t) ? 'ok' : 'off'}">${esc(t)}</span>`).join('')}
            ${job.status !== 'new' ? `<span class="tag state-${esc(job.status)}">${esc(STATUS_LABEL[job.status] || job.status)}</span>` : ''}
            <span class="muted small">${esc(formatDate(job.receivedAt))}</span>
          </div>
          ${also.length ? `<div class="jf-also">Also on: ${also.map((entry) => `<a href="${esc(safeUrl(entry.url))}" target="_blank" rel="noopener">${esc(portalName(entry.portal))}</a>`).join(', ')}</div>` : ''}
          ${job.matched && job.matched.length ? `<div class="jf-why">${icon('check')}<span>Matches: ${esc(job.matched.join(', '))}</span></div>` : ''}
          ${job.reasons && job.reasons.length ? `<div class="jf-reasons">${esc(job.reasons.join(' · '))}</div>` : ''}
          ${hrLine(job)}
          ${job.scam ? `<div class="jf-scam">${icon('alert')}${esc(job.scam)}</div>` : ''}
        </div>
        <div class="jf-actions">
          <a class="btn primary sm" href="${esc(safeUrl(job.url))}" target="_blank" rel="noopener" data-open="${esc(job.id)}">${icon('external')}Open &amp; apply</a>
          ${tracked
    ? `<button type="button" class="btn ghost sm" data-track>${icon('kanban')}In tracker</button>`
    : job.status === 'applied'
      ? `<button type="button" class="btn ghost sm" data-status="new">Undo applied</button>`
      : `<button type="button" class="btn ghost sm" data-status="applied">${icon('check')}Mark applied</button>`}
          <button type="button" class="btn ghost sm" data-email>${icon('mail')}Apply by email</button>
          ${tracked ? '' : job.status === 'ignored' ? '<button type="button" class="btn ghost sm" data-status="new">Restore</button>' : '<button type="button" class="act" data-status="ignored">Ignore</button>'}
        </div>
      </article>`;
  }

  // "HR: hr@acme.example · found in the job alert" under the job, when an address is known.
  function hrLine(job) {
    if (!job.hrEmail) return '';
    const source = window.HrContacts.sourceOf(job.hrEmailSource);
    return `<div class="jf-hr">${icon('mail')}<span>HR: <b>${esc(job.hrEmail)}</b>${source ? ` <span class="muted">· ${esc(source.hint)}</span>` : ''}</span></div>`;
  }

  // ---------- selection + bulk actions ----------
  let bulkBusy = false;
  function renderSelection() {
    const count = selected.size;
    const withEmail = [...selected.values()].filter((job) => job.hrEmail).length;
    const onPage = [...pageItems.keys()];
    const pickedOnPage = onPage.filter((id) => selected.has(id)).length;
    const all = $('#jfSelectAll');
    all.checked = onPage.length > 0 && pickedOnPage === onPage.length;
    all.indeterminate = pickedOnPage > 0 && pickedOnPage < onPage.length;
    all.disabled = !onPage.length;
    $('#jfSelInfo').textContent = count ? `${count} selected${count > pickedOnPage ? ` (${count - pickedOnPage} on other pages)` : ''}` : '';
    $('#jfBulkBar').classList.toggle('hidden', !count);
    $('#jfBulkText').innerHTML = count ? `<b>${count}</b> selected · <b>${withEmail}</b> with HR email` : '';
    const apply = $('#jfBulkApply');
    apply.querySelector('span').textContent = `Apply to ${count} selected`;
    apply.disabled = bulkBusy || count > window.JobApply.MAX_BULK;
    apply.dataset.tip = count > window.JobApply.MAX_BULK ? `Select at most ${window.JobApply.MAX_BULK} jobs.` : 'Same subject and message for all, one email every few minutes';
    ['#jfBulkMark', '#jfBulkIgnore'].forEach((selector) => {
      const button = $(selector);
      button.disabled = bulkBusy || count > MAX_BULK_STATUS;
      if (count > MAX_BULK_STATUS) button.dataset.tip = `Select at most ${MAX_BULK_STATUS} jobs.`; else delete button.dataset.tip;
    });
  }
  function pick(id, on) {
    const job = pageItems.get(id);
    if (on && job) selected.set(id, job); else selected.delete(id);
    const card = $(`.jf-job[data-id="${CSS.escape(id)}"]`);
    if (card) { card.classList.toggle('picked', on); card.querySelector('[data-pick]').checked = on; }
  }
  $('#jfSelectAll').addEventListener('change', (e) => {
    pageItems.forEach((job, id) => pick(id, e.target.checked));
    renderSelection();
  });
  $('#jfBulkClear').addEventListener('click', () => { [...selected.keys()].forEach((id) => pick(id, false)); renderSelection(); });
  $('#jfBulkApply').addEventListener('click', () => { if (selected.size) window.JobApply.openBulk([...selected.values()]); });

  // Mark many jobs applied / ignored in one request.
  async function bulkStatus(status) {
    if (!selected.size || bulkBusy || selected.size > MAX_BULK_STATUS) return;
    // Tracker jobs (replied / interview / offer / rejected) keep their stage; applied jobs are not "applied" again.
    const ids = [...selected.values()].filter((job) => !isTracked(job) && !(status === 'applied' && job.status === 'applied')).map((job) => job.id);
    const kept = selected.size - ids.length;
    const keptText = kept ? ` ${kept} already in the tracker or applied – not changed.` : '';
    if (!ids.length) { ES().toast(`Nothing to change.${keptText}`, 'warn'); return; }
    bulkBusy = true;
    renderSelection();
    try {
      const r = await ES().api('/api/jobfinder/posts', jsonRequest('PATCH', { ids, status }));
      const updated = Number(r && r.updated) || 0;
      const text = `${updated} job${updated === 1 ? '' : 's'} ${status === 'applied' ? 'marked as applied' : 'ignored'}.${keptText}`;
      ES().toast(text);
      announce(text);
      selected.clear();
      loadPosts();
      document.dispatchEvent(new CustomEvent('jf:changed'));
    } catch (err) {
      ES().toast(err.message, 'err');
    } finally {
      bulkBusy = false;
      renderSelection();
    }
  }
  $('#jfBulkMark').addEventListener('click', () => bulkStatus('applied'));
  $('#jfBulkIgnore').addEventListener('click', () => bulkStatus('ignored'));
  // An application went out: jobs are now "applied"; start a fresh selection.
  document.addEventListener('jf:applied', () => { selected.clear(); loadPosts(); });
  // A contact was added or deleted: HR emails on the cards may change.
  document.addEventListener('hr:changed', () => { if (settings) loadPosts(); });
  // The tracker changed a job's stage: the list shows stages too.
  document.addEventListener('jf:changed', (e) => { if (e.detail === 'tracker' && settings) loadPosts(); });

  // One job's status; the card's buttons wait for the answer.
  async function setStatus(id, status) {
    const card = $(`.jf-job[data-id="${CSS.escape(id)}"]`);
    const buttons = card ? $$('button', card) : [];
    if (buttons.some((button) => button.disabled)) return;
    buttons.forEach((button) => { button.disabled = true; });
    try {
      await patchPost(id, { status });
      const job = pageItems.get(id);
      const text = status === 'applied' ? 'Marked as applied.' : status === 'ignored' ? 'Job hidden.' : 'Updated.';
      ES().toast(text);
      announce(`${job ? job.title : 'Job'}: ${text}`);
      loadPosts();
      document.dispatchEvent(new CustomEvent('jf:changed'));
    } catch (err) {
      buttons.forEach((button) => { button.disabled = false; });
      ES().toast(err.message, 'err');
    }
  }

  // After opening the portal, offer a one-tap "mark applied".
  function offerMarkApplied(card) {
    const job = pageItems.get(card.dataset.id);
    if (!job || !['new', 'ignored'].includes(job.status)) return;
    setTimeout(() => {
      if (card.querySelector('.jf-ask')) return;
      card.querySelector('.jf-main').insertAdjacentHTML('beforeend', '<div class="jf-ask">Did you apply? <button type="button" class="btn primary xs" data-status="applied">Yes, mark applied</button></div>');
    }, 800);
  }

  $('#jfList').addEventListener('click', (e) => {
    if (e.target.closest('[data-goto-setup]')) { e.preventDefault(); showTab('setup'); return; }
    const card = e.target.closest('.jf-job');
    if (!card) return;
    focusIndex = cards().indexOf(card);
    highlight();
    const pickBox = e.target.closest('[data-pick]');
    if (pickBox) { pick(card.dataset.id, pickBox.checked); renderSelection(); return; }
    const statusBtn = e.target.closest('[data-status]');
    if (statusBtn) { setStatus(card.dataset.id, statusBtn.dataset.status); return; }
    if (e.target.closest('[data-email]')) { const job = pageItems.get(card.dataset.id); if (job) window.JobApply.openOne(job); return; }
    if (e.target.closest('[data-track]')) { showTab('tracker'); document.dispatchEvent(new CustomEvent('jf:track', { detail: card.dataset.id })); return; }
    if (e.target.closest('[data-open]')) offerMarkApplied(card);
  });

  // ---------- filters ----------
  const reload = () => { state.page = 1; loadPosts(); };
  function setView(view) {
    state.view = view;
    $$('[data-jf-view]').forEach((b) => { b.classList.toggle('active', b.dataset.jfView === view); b.setAttribute('aria-pressed', String(b.dataset.jfView === view)); });
    $('#jfFilters').classList.toggle('hidden', view === 'top');
    focusIndex = -1;
    reload();
  }
  $$('[data-jf-view]').forEach((b) => b.addEventListener('click', () => { if (b.dataset.jfView !== state.view) setView(b.dataset.jfView); }));
  $('#jfSearch').addEventListener('input', debounce((e) => { state.search = e.target.value.trim(); reload(); }, 300));
  $('#jfFilter').addEventListener('change', (e) => { state.status = e.target.value; reload(); });
  $('#jfPortal').addEventListener('change', (e) => { state.portal = e.target.value; reload(); });
  $('#jfSort').addEventListener('change', (e) => { state.sort = e.target.value; reload(); });
  $('#jfStrong').addEventListener('change', (e) => { state.strong = e.target.checked; reload(); });
  $('#jfMinSalary').addEventListener('input', debounce((e) => {
    const value = parseFloat(e.target.value);
    const next = Number.isFinite(value) && value > 0 ? String(Math.min(value, 200)) : '';
    if (next === state.minSalary) return;
    state.minSalary = next;
    reload();
  }, 400));
  $('#jfPrev').addEventListener('click', () => { if (state.page > 1) { state.page -= 1; focusIndex = -1; loadPosts(); } });
  $('#jfNext').addEventListener('click', () => { if (state.page < state.pages) { state.page += 1; focusIndex = -1; loadPosts(); } });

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

  // ---------- keyboard shortcuts (Jobs list open, not while typing) ----------
  let focusIndex = -1;
  const cards = () => $$('.jf-job', $('#jfList'));
  function announce(text) {
    const live = $('#jfLive');
    live.textContent = '';
    requestAnimationFrame(() => { live.textContent = text; });
  }
  function highlight() {
    cards().forEach((card, index) => card.classList.toggle('kb-focus', index === focusIndex));
  }
  function focusCard(index, { announce: speak = true } = {}) {
    const list = cards();
    if (!list.length) return;
    focusIndex = Math.max(0, Math.min(index, list.length - 1));
    highlight();
    const card = list[focusIndex];
    card.focus({ preventScroll: true });
    card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    const job = pageItems.get(card.dataset.id);
    if (speak && job) announce(`Job ${focusIndex + 1} of ${list.length}: ${job.title}${job.company ? ` at ${job.company}` : ''}, ${Number(job.score) || 0}% match.`);
  }
  const focusedJob = () => {
    const card = cards()[focusIndex];
    return card ? { card, job: pageItems.get(card.dataset.id) } : null;
  };
  function shortcutsActive(event) {
    if (modal.classList.contains('hidden') || currentTab !== 'jobs') return false;
    if ($$('.modal:not(.hidden)').some((other) => other !== modal)) return false;
    if (event.ctrlKey || event.metaKey || event.altKey) return false;
    const target = event.target;
    return !(target.closest && target.closest('input:not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable="true"]'));
  }
  function toggleKeysHelp(show) {
    const box = $('#jfKeys');
    const open = show ?? box.classList.contains('hidden');
    box.classList.toggle('hidden', !open);
    $('#jfKeysBtn').setAttribute('aria-expanded', String(open));
  }
  function closeKeysHelp() { toggleKeysHelp(false); }
  $('#jfKeysBtn').addEventListener('click', () => toggleKeysHelp());
  // Escape closes the shortcuts help first (before the popup's own Escape handler).
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !$('#jfKeys').classList.contains('hidden')) {
      event.stopImmediatePropagation();
      closeKeysHelp();
      $('#jfKeysBtn').focus();
    }
  }, true);
  document.addEventListener('click', (event) => {
    if (!event.target.closest('#jfKeys, #jfKeysBtn')) closeKeysHelp();
  });

  const SHORTCUTS = {
    j: () => focusCard(focusIndex + 1),
    k: () => focusCard(focusIndex <= 0 ? 0 : focusIndex - 1),
    a: (current) => {
      if (isTracked(current.job) || current.job.status === 'applied') { announce(`${current.job.title} is already ${STATUS_LABEL[current.job.status] || current.job.status}.`); return; }
      setStatus(current.job.id, 'applied');
    },
    i: (current) => {
      if (isTracked(current.job)) { announce(`${current.job.title} is in the tracker (${STATUS_LABEL[current.job.status]}) – change it there.`); return; }
      setStatus(current.job.id, 'ignored');
    },
    o: (current) => {
      const url = safeUrl(current.job.url);
      if (url === '#') return;
      window.open(url, '_blank', 'noopener');
      offerMarkApplied(current.card);
    },
    e: (current) => window.JobApply.openOne(current.job),
    x: (current) => {
      const on = !selected.has(current.job.id);
      pick(current.job.id, on);
      renderSelection();
      announce(`${current.job.title} ${on ? 'selected' : 'unselected'}. ${selected.size} selected.`);
    },
  };
  document.addEventListener('keydown', (event) => {
    if (!shortcutsActive(event)) return;
    if (event.key === '?') { event.preventDefault(); toggleKeysHelp(); return; }
    const action = SHORTCUTS[event.key.toLowerCase()];
    if (!action || event.shiftKey) return;
    event.preventDefault();
    if (event.key.toLowerCase() === 'j' || event.key.toLowerCase() === 'k') { action(); return; }
    if (focusIndex < 0) { focusCard(0); return; } // first key press picks the first job
    const current = focusedJob();
    if (current && current.job) action(current);
  });

  // ---------- setup ----------
  const listText = (list) => (list || []).join(', ');
  const clampThreshold = (value) => Math.min(Math.max(parseInt(value, 10) || 85, 60), 100);
  function syncInstant() {
    $('#jfThresholdRow').classList.toggle('off', !$('#jfInstant').checked);
  }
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
    $('#jfInstant').checked = !!settings.instantAlert;
    $('#jfThreshold').value = $('#jfThresholdRange').value = clampThreshold(settings.instantThreshold);
    syncInstant();
    $('#jfResumeName').textContent = settings.resumeName ? `Last used: ${settings.resumeName}` : '';
  }
  $('#jfInstant').addEventListener('change', syncInstant);
  $('#jfThresholdRange').addEventListener('input', (e) => { $('#jfThreshold').value = e.target.value; });
  $('#jfThreshold').addEventListener('input', (e) => { if (e.target.value !== '') $('#jfThresholdRange').value = clampThreshold(e.target.value); });
  $('#jfThreshold').addEventListener('change', (e) => { e.target.value = clampThreshold(e.target.value); $('#jfThresholdRange').value = e.target.value; });
  window.Docs.manager($('#jfDocs'));
  const formValues = () => ({
    enabled: $('#jfEnabled').checked, gmail: $('#jfGmail').value.trim(), password: $('#jfPassword').value,
    keywords: $('#jfKeywords').value, cities: $('#jfCities').value, exclude: $('#jfExclude').value,
    experienceYears: $('#jfYears').value, reportTime: $('#jfReportTime').value, reportVia: $('#jfReportVia').value, remoteOk: $('#jfRemote').checked,
    instantAlert: $('#jfInstant').checked, instantThreshold: clampThreshold($('#jfThreshold').value),
  });
  const FIELD_OF = [[/gmail address/i, 'jfGmail'], [/app password|16 letters|gmail login/i, 'jfPassword'], [/keyword/i, 'jfKeywords'], [/experience/i, 'jfYears']];
  // Gmail address + App Password both needed: mark exactly the box(es) that are empty.
  function markMissingLogin() {
    const missing = [];
    if (!$('#jfGmail').value.trim()) missing.push(['jfGmail', 'Enter your Gmail address.']);
    // The saved App Password only belongs to the saved Gmail address (the server drops it when the address changes).
    const gmail = $('#jfGmail').value.trim().toLowerCase();
    const savedPasswordUsable = settings && settings.hasPassword && gmail === String(settings.gmail || '').toLowerCase();
    if (!$('#jfPassword').value.trim() && !savedPasswordUsable) {
      missing.push(['jfPassword', settings && settings.hasPassword && gmail ? 'Enter the App Password for this Gmail address.' : 'Enter your 16-letter Gmail App Password.']);
    }
    missing.forEach(([field, text]) => setFieldError(field, text));
    if (missing.length) $(`#${missing[0][0]}`).focus();
    return missing.length > 0;
  }
  function showSetupError(message, box = $('#jfSetupMsg')) {
    if (/gmail address and app password/i.test(message) && markMissingLogin()) { showFormMessage(box, ''); return; }
    const field = (FIELD_OF.find(([re]) => re.test(message)) || [])[1];
    if (field) { setFieldError(field, message); showFormMessage(box, ''); } else showFormMessage(box, message);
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
    const testMsg = $('#jfTestMsg');
    showFormMessage($('#jfSetupMsg'), '');
    showFormMessage(testMsg, '');
    if (markMissingLogin()) return;
    showFormMessage(testMsg, 'Connecting to Gmail…', 'info');
    button.disabled = true;
    try {
      const r = await ES().api('/api/jobfinder/test', jsonRequest('POST', formValues()));
      showFormMessage(testMsg, r.message, 'ok');
    } catch (err) {
      showSetupError(err.message, testMsg);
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
    $('#jfResumeName').style.color = ''; // an earlier error turned it red
    try {
      const r = await ES().api('/api/jobfinder/resume', { method: 'POST', body: form });
      const current = $('#jfKeywords').value.split(',').map((k) => k.trim().toLowerCase()).filter(Boolean);
      const merged = [...new Set([...current, ...r.keywords])];
      $('#jfKeywords').value = merged.join(', ');
      $('#jfResumeName').textContent = r.found ? `${r.name}: added ${r.found} skills – check the list and press Save.` : `${r.name}: no known skills found – type your roles and skills.`;
    } catch (err) {
      $('#jfResumeName').textContent = err.message;
      $('#jfResumeName').style.color = 'var(--err)';
    } finally {
      e.target.value = '';
    }
  });

  window.JobFinder = { showTab, patchPost, portalName, safeUrl, formatLpa, STATUS_LABEL, TRACKED, jsonRequest };
})();
