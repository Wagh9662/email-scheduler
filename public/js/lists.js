/* Saved templates: named lists of emails (+ optional subject / message).
   Stored on the server (the source of truth); the browser keeps a read-only copy
   so the list is still usable while offline. */
(() => {
  const $ = (s) => document.querySelector(s);
  const LOCAL = 'es_saved_templates_v1';
  let list = [];
  let loaded = false;
  let editingId = null; // null = nothing open, 'new' = unsaved new template
  let dirty = false;

  const ES = () => window.ES;
  const esc = (s) => ES().esc(s);
  // "1 email" / "3 emails"
  const emailCount = (count) => `${count} email${count === 1 ? '' : 's'}`;
  // " · 2 documents" for templates that attach saved documents
  const docCount = (t) => { const n = (t.documentIds || []).length; return n ? ` · ${n} document${n === 1 ? '' : 's'}` : ''; };
  const fmt = (d) => new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

  function readLocal() {
    try { return JSON.parse(localStorage.getItem(LOCAL) || '[]'); } catch { return []; }
  }
  function writeLocal() {
    try { localStorage.setItem(LOCAL, JSON.stringify(list)); } catch { /* storage full */ }
  }

  async function load() {
    try {
      // The server list is the source of truth: an empty list means the user deleted them
      // (maybe on another device), so the browser copy is never pushed back.
      list = await ES().api('/api/templates');
      loaded = true;
      writeLocal();
    } catch (e) {
      list = readLocal(); // offline: still usable
      loaded = true;
    }
    renderSelect();
    if (!$('#savedModal').classList.contains('hidden')) renderList();
  }
  async function persist(next) {
    const saved = await ES().api('/api/templates', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ templates: next }),
    });
    list = saved;
    writeLocal();
    renderSelect();
    renderList();
    return saved;
  }

  // ---------- job application details (the "Job application template" box) ----------
  const JOB_FIELDS = ['name', 'role', 'exp', 'skills', 'qualification', 'company', 'notice', 'phone', 'link'];
  const EXP_LABEL = { fresher: 'Fresher', '0.5': '6 months', '10+': '10+ years' };
  function readJob() {
    const job = {};
    JOB_FIELDS.forEach((f) => { const el = $('#tpl-' + f); job[f] = el ? el.value.trim() : ''; });
    job.tone = (document.querySelector('input[name=tplTone]:checked') || {}).value || 'formal';
    return job.name || job.role || job.skills ? job : null;
  }
  function applyJob(job) {
    if (!job) return;
    JOB_FIELDS.forEach((f) => { const el = $('#tpl-' + f); if (el && job[f] !== undefined) el.value = job[f]; });
    const exp = $('#tpl-exp');
    if (exp) exp.dispatchEvent(new Event('change'));
    const tone = document.querySelector(`input[name=tplTone][value="${CSS.escape(job.tone || 'formal')}"]`);
    if (tone) tone.checked = true;
    try { localStorage.setItem('es_job_profile', JSON.stringify(job)); } catch { /* ignore */ }
  }
  function jobSummary(job) {
    if (!job) return '';
    const exp = job.exp ? (EXP_LABEL[job.exp] || `${job.exp} yr${job.exp === '1' ? '' : 's'}`) : '';
    return [job.name, job.role, exp, job.skills].filter(Boolean).map(esc).join(' · ');
  }
  let editingJob = null;
  function showEditingJob() {
    $('#sv-job-info').innerHTML = editingJob
      ? `<b>${jobSummary(editingJob)}</b>`
      : 'No job details saved with this template. Fill the "Job application template" box on the form, then tap <b>Use current job details</b>.';
    $('#sv-job-remove').classList.toggle('hidden', !editingJob);
  }
  $('#sv-job-take').addEventListener('click', () => {
    const job = readJob();
    if (!job) { ES().toast('Fill your name, job role or skills in the "Job application template" box first.', 'warn'); return; }
    editingJob = job; dirty = true; $('#sv-status').textContent = 'Unsaved changes';
    showEditingJob();
  });
  $('#sv-job-remove').addEventListener('click', () => {
    editingJob = null; dirty = true; $('#sv-status').textContent = 'Unsaved changes';
    showEditingJob();
  });

  // ---------- parsing / validation of the textareas ----------
  function parseEmails(text) {
    const raw = String(text || '').split(/[\s,;]+/).map((s) => s.trim().replace(/^[<"'(]+|[>"').]+$/g, '').toLowerCase()).filter(Boolean);
    const seen = new Set();
    const valid = [];
    const invalid = [];
    let dups = 0;
    for (const e of raw) {
      if (seen.has(e)) { dups++; continue; }
      seen.add(e);
      (ES().isValidEmail(e) ? valid : invalid).push(e);
    }
    return { valid, invalid, dups };
  }
  function info(field) {
    const p = parseEmails($('#sv-' + field).value);
    const el = $(`#sv-${field}-info`);
    const parts = [];
    if (p.valid.length || field === 'to') parts.push(`${p.valid.length} email${p.valid.length === 1 ? '' : 's'}`);
    if (p.dups) parts.push(`${p.dups} duplicate${p.dups > 1 ? 's' : ''} will be removed`);
    if (p.invalid.length) parts.push(`invalid: ${p.invalid.slice(0, 4).join(', ')}${p.invalid.length > 4 ? '…' : ''}`);
    el.textContent = parts.join(' · ');
    el.className = 'field-msg ' + (p.invalid.length ? 'err' : p.dups ? 'warn' : 'ok');
    return p;
  }

  // ---------- compose bar ----------
  function renderSelect() {
    const sel = $('#savedSelect');
    const current = sel.value;
    sel.innerHTML = `<option value="">${list.length ? `Saved templates (${list.length})…` : 'No saved templates yet'}</option>` +
      list.map((t) => `<option value="${esc(t.id)}">${esc(t.name)} · ${emailCount(t.to.length + t.cc.length + t.bcc.length)}${docCount(t)}${t.job ? ' · job details' : ''}</option>`).join('');
    if (list.some((t) => t.id === current)) sel.value = current;
  }
  $('#savedUse').addEventListener('click', () => {
    const t = list.find((x) => x.id === $('#savedSelect').value);
    if (!t) { ES().toast('Choose a saved template first.', 'warn'); return; }
    useTemplate(t);
  });
  $('#savedSelect').addEventListener('change', () => {
    const t = list.find((x) => x.id === $('#savedSelect').value);
    if (t && !ES().hasContent()) useTemplate(t); // empty form: fill straight away
  });
  function useTemplate(t) {
    let how = 'replace';
    if (ES().hasContent()) {
      how = confirm(`Fill the form with "${t.name}"?\n\nOK = replace what's in the form\nCancel = add these emails to the current ones`) ? 'replace' : 'add';
    }
    ES().apply(t, how);
    if (t.job) applyJob(t.job);
    ES().toast(`"${t.name}" loaded: ${t.to.length} in To${t.cc.length ? `, ${t.cc.length} CC` : ''}${t.bcc.length ? `, ${t.bcc.length} BCC` : ''}${docCount(t).replace(' · ', ' + ')}${t.job ? ' + job details' : ''}. You can still add or remove emails before scheduling.`);
    closeModal();
  }
  $('#savedSaveCurrent').addEventListener('click', async () => {
    const cur = ES().current();
    if (!cur.to.length && !cur.cc.length && !cur.bcc.length) { ES().toast('Add some emails to the form first.', 'warn'); return; }
    const name = (prompt('Name for this template (e.g. "HR – Pune"):') || '').trim();
    if (!name) return;
    const existing = list.find((t) => t.name.toLowerCase() === name.toLowerCase());
    if (existing && !confirm(`"${existing.name}" already exists. Replace it with the current form?`)) return;
    const t = { id: existing ? existing.id : undefined, name, ...cur, job: readJob(), updatedAt: new Date().toISOString() };
    try {
      await persist(existing ? list.map((x) => (x.id === existing.id ? t : x)) : [...list, t]);
      ES().toast(`Saved "${name}" (${emailCount(cur.to.length + cur.cc.length + cur.bcc.length)}${docCount(t).replace(' · ', ' + ')}${t.job ? ' + job details' : ''}).`);
    } catch (e) { ES().toast(e.message, 'err'); }
  });

  // ---------- manage modal ----------
  const modal = $('#savedModal');
  const confirmDiscard = () => {
    if (dirty && !confirm('You have unsaved changes. Close anyway?')) return false;
    dirty = false;
    return true;
  };
  async function openModal() {
    window.UI.openModal(modal, { beforeClose: confirmDiscard });
    if (!loaded) await load();
    renderList();
    if (!editingId && list.length) openEditor(list[0].id);
    if (!list.length) openEditor('new');
  }
  const closeModal = () => window.UI.closeModal(modal);
  $('#savedManage').addEventListener('click', openModal);
  $('#savedClose').setAttribute('data-close', '');

  function renderList() {
    const q = $('#savedFilter').value.trim().toLowerCase();
    const shown = list.filter((t) => !q || t.name.toLowerCase().includes(q) || t.to.some((e) => e.includes(q)));
    $('#savedList').innerHTML = shown.length ? shown.map((t) => `
      <li data-id="${esc(t.id)}" class="${t.id === editingId ? 'active' : ''}">
        <div class="nm">${esc(t.name)}${t.job ? '<span class="job-tag">JOB</span>' : ''}</div>
        <div class="meta">${t.to.length} To${t.cc.length ? ` · ${t.cc.length} CC` : ''}${t.bcc.length ? ` · ${t.bcc.length} BCC` : ''}${docCount(t)} · ${fmt(t.updatedAt)}</div>
      </li>`).join('') : `<li class="muted small">${list.length ? 'No match.' : 'No templates yet.'}</li>`;
  }
  $('#savedFilter').addEventListener('input', renderList);
  $('#savedList').addEventListener('click', (e) => {
    const li = e.target.closest('li[data-id]');
    if (!li || li.dataset.id === editingId) return;
    if (dirty && !confirm('Discard unsaved changes?')) return;
    openEditor(li.dataset.id);
  });
  $('#savedNew').addEventListener('click', () => {
    if (dirty && !confirm('Discard unsaved changes?')) return;
    openEditor('new');
  });

  // Saved documents attached by the template being edited.
  const editorDocs = window.Docs.picker($('#sv-docs'), {
    labelledBy: 'sv-docs-lbl',
    emptyText: 'No saved documents yet.',
    onChange: () => { if (editingId) { dirty = true; $('#sv-status').textContent = 'Unsaved changes'; } },
  });

  function openEditor(id) {
    editingId = id;
    dirty = false;
    const t = id === 'new' ? { name: '', to: [], cc: [], bcc: [], subject: '', body: '' } : list.find((x) => x.id === id);
    if (!t) { editingId = null; return; }
    $('#savedEmpty').classList.add('hidden');
    $('#savedForm').classList.remove('hidden');
    $('#sv-name').value = t.name;
    $('#sv-to').value = t.to.join('\n');
    $('#sv-cc').value = t.cc.join('\n');
    $('#sv-bcc').value = t.bcc.join('\n');
    $('#sv-subject').value = t.subject || '';
    $('#sv-body').value = t.body || '';
    editingJob = id === 'new' ? readJob() : (t.job || null);
    editorDocs.set(id === 'new' ? ES().current().documentIds : (t.documentIds || []));
    dirty = false; // setting the chips is not a change
    showEditingJob();
    $('#sv-delete').classList.toggle('hidden', id === 'new');
    $('#sv-status').textContent = id === 'new' ? 'New template' : `Last saved ${fmt(t.updatedAt)}`;
    ['to', 'cc', 'bcc'].forEach(info);
    renderList();
    if (id === 'new') $('#sv-name').focus();
  }
  ['sv-name', 'sv-to', 'sv-cc', 'sv-bcc', 'sv-subject', 'sv-body'].forEach((id) => $('#' + id).addEventListener('input', () => {
    dirty = true;
    $('#sv-status').textContent = 'Unsaved changes';
    if (/^sv-(to|cc|bcc)$/.test(id)) info(id.slice(3));
  }));

  function readEditor() {
    const name = $('#sv-name').value.trim();
    const to = info('to');
    const cc = info('cc');
    const bcc = info('bcc');
    if (!name) throw new Error('Give the template a name.');
    if (to.invalid.length || cc.invalid.length || bcc.invalid.length) throw new Error('Fix or remove the invalid emails (shown in red).');
    if (!to.valid.length && !cc.valid.length && !bcc.valid.length) throw new Error('Add at least one email.');
    const clash = list.find((t) => t.name.toLowerCase() === name.toLowerCase() && t.id !== editingId);
    if (clash) throw new Error(`Another template is already named "${clash.name}".`);
    // Same address in two boxes: keep it in the first one only.
    const ccOnly = cc.valid.filter((e) => !to.valid.includes(e));
    const bccOnly = bcc.valid.filter((e) => !to.valid.includes(e) && !ccOnly.includes(e));
    return {
      id: editingId === 'new' ? undefined : editingId,
      name, to: to.valid, cc: ccOnly, bcc: bccOnly,
      subject: $('#sv-subject').value.trim(), body: $('#sv-body').value,
      job: editingJob,
      documentIds: editorDocs.get(),
      updatedAt: new Date().toISOString(),
    };
  }
  // Saves the open template. Returns true when it was saved.
  async function saveEditor() {
    let t;
    try { t = readEditor(); } catch (e) { ES().toast(e.message, 'err'); return false; }
    const btn = $('#sv-save');
    btn.disabled = true;
    try {
      const next = editingId === 'new' ? [...list, t] : list.map((x) => (x.id === editingId ? t : x));
      const saved = await persist(next);
      const fresh = saved.find((x) => x.name.toLowerCase() === t.name.toLowerCase()) || t;
      dirty = false;
      if (fresh.id) openEditor(fresh.id);
      ES().toast(`Saved "${fresh.name}" – ${emailCount(fresh.to.length + fresh.cc.length + fresh.bcc.length)}.`);
      return true;
    } catch (e) {
      ES().toast(e.message, 'err');
      return false;
    } finally {
      btn.disabled = false;
    }
  }
  $('#sv-save').addEventListener('click', saveEditor);
  $('#sv-delete').addEventListener('click', async () => {
    const t = list.find((x) => x.id === editingId);
    if (!t || !confirm(`Delete "${t.name}"? This can't be undone.`)) return;
    try {
      await persist(list.filter((x) => x.id !== t.id));
      dirty = false;
      editingId = null;
      $('#savedForm').classList.add('hidden');
      $('#savedEmpty').classList.remove('hidden');
      if (list.length) openEditor(list[0].id);
      ES().toast(`Deleted "${t.name}".`);
    } catch (e) { ES().toast(e.message, 'err'); }
  });
  $('#sv-use').addEventListener('click', async () => {
    let t;
    try { t = readEditor(); } catch (e) { ES().toast(e.message, 'err'); return; }
    if (dirty && confirm('Save your changes to this template first?') && !(await saveEditor())) return;
    dirty = false;
    useTemplate(t);
  });

  // Load once the user is logged in (the job list loading means the API is reachable).
  document.addEventListener('jobs:loaded', () => { if (!loaded) load(); }, { once: false });
  // Signed out: forget this account's templates (the next account loads its own).
  document.addEventListener('es:logout', () => { list = []; loaded = false; editingId = null; dirty = false; renderSelect(); });
})();
