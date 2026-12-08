/* Job finder → Tracker: applied jobs as a board (Applied, Replied, Interview, Offer, Rejected).
   Cards move by drag & drop (desktop) or the "Move to" box (everywhere, keyboard friendly).
   Clicking a card opens the details panel: notes, interview date, follow-up date, follow-up email. */
(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const { esc, icon, debounce } = window.UI;
  const ES = () => window.ES;
  const JF = () => window.JobFinder;

  const pane = $('#jfTrackerPane');
  const boardEl = $('#tkBoard');
  const editor = $('#tkEditor');
  const COLUMNS = ['applied', 'replied', 'interview', 'offer', 'rejected'];
  let board = null; // { columns: { applied: [...] }, counts }
  let loadRequest = 0;
  let editingId = null;
  let pendingEditId = null; // "In tracker" from the Jobs list: open this job once loaded
  let saveChain = Promise.resolve();
  const moving = new Set(); // ids with a stage change in flight

  // ---------- dates ----------
  const pad = (n) => String(n).padStart(2, '0');
  const toLocalDateTime = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const toLocalDate = (iso) => toLocalDateTime(iso).slice(0, 10);
  const shortDay = (iso) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  const shortDayTime = (iso) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const isPast = (iso) => new Date(iso).getTime() < Date.now();
  // A follow-up date is a whole day: overdue only once that day is over.
  const followOverdue = (iso) => { const day = new Date(iso); day.setHours(23, 59, 59, 999); return day.getTime() < Date.now(); };

  function announce(text) {
    const live = $('#tkLive');
    live.textContent = '';
    requestAnimationFrame(() => { live.textContent = text; });
  }
  const allJobs = () => (board ? COLUMNS.flatMap((col) => board.columns[col] || []) : []);
  const findJob = (id) => allJobs().find((job) => job.id === id);
  const columnOf = (id) => COLUMNS.find((col) => (board.columns[col] || []).some((job) => job.id === id));

  // ---------- load + render ----------
  async function load() {
    const id = ++loadRequest;
    if (!board) boardEl.innerHTML = '<div class="empty">Loading…</div>';
    try {
      const data = await ES().api('/api/jobfinder/tracker');
      if (id !== loadRequest) return;
      board = { columns: data.columns || {}, counts: data.counts || {} };
      render();
      if (pendingEditId) { const target = pendingEditId; pendingEditId = null; if (findJob(target)) openEditor(target); }
      else if (editingId && !findJob(editingId)) closeEditor();
    } catch (err) {
      if (id === loadRequest) boardEl.innerHTML = `<div class="empty">${icon('alert')}${esc(err.message)}</div>`;
    }
  }

  function chips(job) {
    const out = [];
    if (job.interviewAt) {
      out.push(isPast(job.interviewAt)
        ? `<span class="tag off">${icon('calendar')}Interview was ${esc(shortDay(job.interviewAt))}</span>`
        : `<span class="tag info">${icon('calendar')}Interview ${esc(shortDayTime(job.interviewAt))}</span>`);
    }
    if (job.followUpAt) {
      out.push(followOverdue(job.followUpAt)
        ? `<span class="tag no">${icon('alert')}Follow-up overdue · ${esc(shortDay(job.followUpAt))}</span>`
        : `<span class="tag due">${icon('clock')}Follow up ${esc(shortDay(job.followUpAt))}</span>`);
    }
    return out.length ? `<div class="tk-chips">${out.join('')}</div>` : '';
  }

  function stageOptions(current) {
    return COLUMNS.map((col) => `<option value="${col}"${col === current ? ' selected' : ''}>${esc(JF().STATUS_LABEL[col])}</option>`).join('');
  }

  function card(job, column) {
    const when = job.statusAt || job.receivedAt;
    return `
      <article class="tk-card${editingId === job.id ? ' editing' : ''}" draggable="true" data-id="${esc(job.id)}">
        <button type="button" class="tk-title" data-edit aria-label="Details for ${esc(job.title)}">${esc(job.title || 'Job')}</button>
        <div class="tk-sub">${esc(job.company || '')}${when ? `<span class="muted"> · ${esc(shortDay(when))}</span>` : ''}</div>
        ${chips(job)}
        <label class="tk-move"><span>Move to</span><select class="input" data-move aria-label="Move ${esc(job.title)} to"${moving.has(job.id) ? ' disabled' : ''}>${stageOptions(column)}</select></label>
      </article>`;
  }

  function render() {
    if (!board) return;
    const total = allJobs().length;
    boardEl.innerHTML = COLUMNS.map((col) => {
      const jobs = board.columns[col] || [];
      const count = Number.isFinite(board.counts[col]) ? board.counts[col] : jobs.length;
      return `
        <section class="tk-col col-${col}" data-col="${col}" aria-labelledby="tk-h-${col}">
          <h3 class="tk-col-head" id="tk-h-${col}">${esc(JF().STATUS_LABEL[col])} <span class="n">${count}</span></h3>
          <div class="tk-cards" data-drop="${col}">${jobs.length ? jobs.map((job) => card(job, col)).join('') : '<p class="tk-empty">Nothing here yet</p>'}</div>
        </section>`;
    }).join('') + (total ? '' : `<div class="tk-none">${icon('kanban')}<span>Jobs you apply to show up here. Mark a job <b>applied</b> in the Jobs tab to start.</span></div>`);
  }

  // ---------- move between columns ----------
  async function move(id, status) {
    const from = columnOf(id);
    const job = findJob(id);
    if (!job || !from || from === status || moving.has(id)) { render(); return; }
    moving.add(id);
    // Move it on screen straight away; the reload below brings the server's version.
    board.columns[from] = board.columns[from].filter((item) => item.id !== id);
    board.columns[status] = [{ ...job, status }, ...(board.columns[status] || [])];
    if (Number.isFinite(board.counts[from])) board.counts[from] -= 1;
    if (Number.isFinite(board.counts[status])) board.counts[status] += 1;
    render();
    try {
      await JF().patchPost(id, { status });
      announce(`${job.title} moved to ${JF().STATUS_LABEL[status]}.`);
      if (editingId === id) $('#tkEdStatus').value = status;
      document.dispatchEvent(new CustomEvent('jf:changed', { detail: 'tracker' }));
    } catch (err) {
      ES().toast(err.message, 'err');
    } finally {
      moving.delete(id);
      load();
    }
  }

  boardEl.addEventListener('change', (e) => {
    const select = e.target.closest('[data-move]');
    if (select) move(select.closest('.tk-card').dataset.id, select.value);
  });
  boardEl.addEventListener('click', (e) => {
    const cardEl = e.target.closest('.tk-card');
    if (!cardEl || e.target.closest('.tk-move')) return;
    openEditor(cardEl.dataset.id);
  });

  // Drag & drop (mouse); the "Move to" box is the keyboard / touch way.
  let dragId = null;
  boardEl.addEventListener('dragstart', (e) => {
    const cardEl = e.target.closest('.tk-card');
    if (!cardEl) return;
    dragId = cardEl.dataset.id;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragId);
    cardEl.classList.add('dragging');
  });
  boardEl.addEventListener('dragend', () => {
    dragId = null;
    $$('.dragging, .drop-on', boardEl).forEach((el) => el.classList.remove('dragging', 'drop-on'));
  });
  boardEl.addEventListener('dragover', (e) => {
    const col = e.target.closest('.tk-col');
    if (!col || !dragId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    $$('.tk-col.drop-on', boardEl).forEach((el) => { if (el !== col) el.classList.remove('drop-on'); });
    col.classList.add('drop-on');
  });
  boardEl.addEventListener('dragleave', (e) => {
    const col = e.target.closest('.tk-col');
    if (col && !col.contains(e.relatedTarget)) col.classList.remove('drop-on');
  });
  boardEl.addEventListener('drop', (e) => {
    const col = e.target.closest('.tk-col');
    if (!col || !dragId) return;
    e.preventDefault();
    const id = dragId;
    dragId = null;
    col.classList.remove('drop-on');
    move(id, col.dataset.col);
  });

  // ---------- details panel ----------
  function fillEditor(job) {
    $('#tkEdTitle').textContent = job.title || 'Job';
    $('#tkEdSub').textContent = [job.company, job.location].filter(Boolean).join(' · ');
    $('#tkEdStatus').innerHTML = stageOptions(columnOf(job.id));
    $('#tkEdNotes').value = job.notes || '';
    $('#tkEdInterview').value = job.interviewAt ? toLocalDateTime(job.interviewAt) : '';
    $('#tkEdFollow').value = job.followUpAt ? toLocalDate(job.followUpAt) : '';
    const url = JF().safeUrl(job.url);
    $('#tkEdOpen').href = url;
    $('#tkEdOpen').classList.toggle('hidden', url === '#');
    setMsg('');
  }
  function openEditor(id) {
    const job = findJob(id);
    if (!job) return;
    if (editingId && editingId !== id) saveNotesNow();
    editingId = id;
    fillEditor(job);
    editor.classList.remove('hidden');
    pane.classList.add('tk-editing');
    $$('.tk-card', boardEl).forEach((el) => el.classList.toggle('editing', el.dataset.id === id));
    $('#tkEdNotes').focus({ preventScroll: true });
  }
  function closeEditor() {
    if (editingId) saveNotesNow();
    const id = editingId;
    editingId = null;
    editor.classList.add('hidden');
    pane.classList.remove('tk-editing');
    $$('.tk-card.editing', boardEl).forEach((el) => el.classList.remove('editing'));
    const cardButton = id && $(`.tk-card[data-id="${CSS.escape(id)}"] [data-edit]`, boardEl);
    if (cardButton) cardButton.focus({ preventScroll: true });
  }
  $('#tkEdClose').addEventListener('click', closeEditor);
  // Escape closes the details panel before the whole Job finder popup.
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !editingId || pane.classList.contains('hidden')) return;
    if ($$('.modal:not(.hidden)').some((other) => other.id !== 'jobFinderModal')) return;
    e.stopImmediatePropagation();
    closeEditor();
  }, true);

  function setMsg(text, type = 'ok') {
    const box = $('#tkEdMsg');
    box.textContent = text;
    box.className = 'field-msg' + (text ? ` ${type}` : '');
  }

  // Saves one change for one job; saves run one after another so they never overtake each other.
  function save(id, fields, doneText = 'Saved.') {
    saveChain = saveChain.then(async () => {
      if (editingId === id) setMsg('Saving…', 'info');
      try {
        const updated = await JF().patchPost(id, fields);
        const job = findJob(id);
        if (job) Object.assign(job, fields, updated && typeof updated === 'object' ? updated : {});
        if (editingId === id) setMsg(doneText);
        render();
      } catch (err) {
        if (editingId === id) setMsg(err.message, 'err'); else ES().toast(err.message, 'err');
      }
    });
    return saveChain;
  }

  const notesValue = () => $('#tkEdNotes').value.slice(0, 2000);
  function saveNotesNow() {
    const job = editingId && findJob(editingId);
    if (!job || notesValue() === (job.notes || '')) return;
    job.notes = notesValue(); // remember at once: a second trigger must not save it again
    save(job.id, { notes: job.notes }, 'Notes saved.');
  }
  $('#tkEdNotes').addEventListener('input', debounce(saveNotesNow, 1200));
  $('#tkEdNotes').addEventListener('blur', saveNotesNow);

  $('#tkEdStatus').addEventListener('change', (e) => { if (editingId) move(editingId, e.target.value); });
  $('#tkEdInterview').addEventListener('change', (e) => {
    if (!editingId) return;
    const value = e.target.value;
    if (value && isNaN(new Date(value))) { setMsg('Choose a valid date and time.', 'err'); return; }
    save(editingId, { interviewAt: value ? new Date(value).toISOString() : null }, value ? 'Interview date saved.' : 'Interview date removed.');
  });
  $('#tkEdFollow').addEventListener('change', (e) => {
    if (!editingId) return;
    const value = e.target.value;
    // A follow-up day is stored as 9 AM local time on that day.
    const at = value ? new Date(`${value}T09:00`) : null;
    if (at && isNaN(at)) { setMsg('Choose a valid date.', 'err'); return; }
    save(editingId, { followUpAt: at ? at.toISOString() : null }, at ? 'Follow-up date saved.' : 'Follow-up date removed.');
  });

  // Follow-up email: the normal Apply-by-email popup, with a follow-up subject and message.
  function followUpBody(job) {
    const name = window.JobApply.myName();
    const at = job.company ? ` at ${job.company}` : '';
    const applied = job.statusAt ? ` on ${new Date(job.statusAt).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })}` : '';
    return [
      'Dear Hiring Manager,',
      '',
      `I applied for the ${job.title || 'open'} role${at}${applied} and wanted to follow up on my application. I'm still very interested and would be glad to share anything else you need.`,
      '',
      'Thank you for your time.',
      '',
      'Regards,',
      name,
    ].join('\n').trim();
  }
  $('#tkEdEmail').addEventListener('click', () => {
    const job = editingId && findJob(editingId);
    if (!job) return;
    saveNotesNow();
    window.JobApply.openOne(job, { subject: `Following up – ${job.title || 'my application'}`.slice(0, 255), body: followUpBody(job) });
  });

  // ---------- when to load ----------
  document.addEventListener('jf:tab', (e) => { if (e.detail === 'tracker') load(); else if (editingId) closeEditor(); });
  document.addEventListener('jf:track', (e) => { pendingEditId = e.detail; });
  const reloadIfShown = () => { if (!pane.classList.contains('hidden')) load(); };
  document.addEventListener('jf:applied', reloadIfShown);
  document.addEventListener('jf:changed', (e) => { if (e.detail !== 'tracker') reloadIfShown(); });
  document.addEventListener('es:logout', () => {
    loadRequest += 1;
    board = null;
    editingId = null;
    pendingEditId = null;
    editor.classList.add('hidden');
    pane.classList.remove('tk-editing');
    boardEl.innerHTML = '';
  });
})();
