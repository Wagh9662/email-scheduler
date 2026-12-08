/* "My documents": the user's saved resume / documents (max 3), shared by Job finder Setup, the compose form,
   saved templates and the Apply-by-email popups. One list in memory; every view re-renders on "docs:changed". */
(() => {
  const { esc, icon, formatDate } = window.UI;
  const ES = () => window.ES;
  const MAX_DOCUMENTS = 3;
  const MAX_BYTES = 5 * 1024 * 1024;
  const ACCEPT = '.pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document';

  let list = null; // null = not loaded yet
  let request = 0;
  let pending = null;

  const fmtSize = (bytes) => (bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(2)} MB`);
  const notify = () => document.dispatchEvent(new CustomEvent('docs:changed', { detail: list || [] }));
  const byId = (id) => (list || []).find((doc) => doc.id === id);

  // The starred default is remembered per account on this device.
  function defaultKey() {
    const me = ES() && ES().getMe();
    return me && me.user ? `es_default_doc_${me.user.id}` : '';
  }
  // The default document id: the starred one if it still exists, else the first one.
  function defaultId() {
    if (!list || !list.length) return '';
    const key = defaultKey();
    const starred = key ? localStorage.getItem(key) : '';
    return (byId(starred) || list[0]).id;
  }
  function setDefault(id) {
    const key = defaultKey();
    if (key && byId(id)) localStorage.setItem(key, id);
    notify();
  }

  // Loads the list once (or again with force). The newest request wins.
  function load(force = false) {
    if (list && !force) return Promise.resolve(list);
    if (pending && !force) return pending;
    const id = ++request;
    pending = ES().api('/api/documents').then((docs) => {
      if (id !== request) return list || [];
      list = Array.isArray(docs) ? docs : [];
      notify();
      return list;
    }).catch((err) => {
      // Not loaded: show the empty state (with Upload) instead of "Loading…" forever.
      if (id === request && list === null) { list = []; notify(); }
      throw err;
    }).finally(() => { if (id === request) pending = null; });
    return pending;
  }

  // Uploads one file. Throws an Error (with .data = { field, error }) when the server refuses it.
  async function upload(file) {
    if (!file) throw new Error('Choose a PDF, DOC or DOCX file (max 5 MB).');
    if (!/\.(pdf|docx?)$/i.test(file.name)) throw new Error('Only PDF, DOC or DOCX files can be saved.');
    if (file.size > MAX_BYTES) throw new Error('The file is larger than 5 MB.');
    if (list && list.length >= MAX_DOCUMENTS) throw new Error(`You can save at most ${MAX_DOCUMENTS} documents. Delete one first.`);
    const form = new FormData();
    form.append('document', file, file.name);
    const doc = await ES().api('/api/documents', { method: 'POST', body: form });
    request += 1; // a list request still running would not include the new file
    list = [...(list || []), doc];
    notify();
    return doc;
  }
  async function remove(id) {
    await ES().api(`/api/documents/${encodeURIComponent(id)}`, { method: 'DELETE' });
    request += 1;
    list = (list || []).filter((doc) => doc.id !== id);
    notify();
  }

  // Ids that still exist, in the saved order, max 3.
  const keepKnown = (ids) => (list ? (list.filter((doc) => (ids || []).includes(doc.id)).map((doc) => doc.id)) : [...(ids || [])]).slice(0, MAX_DOCUMENTS);
  const namesOf = (ids) => keepKnown(ids).map((id) => (byId(id) || {}).name).filter(Boolean);

  // Small "upload" control: a button-styled label around a hidden file input.
  const uploadControl = (label, cls) => `<label class="btn ghost ${cls}" data-doc-upload>${icon('upload')} ${esc(label)}<input type="file" accept="${ACCEPT}" hidden /></label>`;

  // Runs an upload from a control and reports problems in `msgEl`.
  async function uploadFrom(input, msgEl, onDone) {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    const label = input.closest('[data-doc-upload]');
    label.classList.add('busy');
    label.setAttribute('aria-disabled', 'true');
    input.disabled = true;
    if (msgEl) window.UI.showFormMessage(msgEl, 'Uploading…', 'info');
    try {
      const doc = await upload(file);
      if (msgEl) window.UI.showFormMessage(msgEl, '');
      ES().toast(`Saved "${doc.name}".`);
      if (onDone) onDone(doc);
    } catch (err) {
      if (msgEl) window.UI.showFormMessage(msgEl, err.message); else ES().toast(err.message, 'err');
    } finally {
      label.classList.remove('busy');
      label.removeAttribute('aria-disabled');
      input.disabled = false;
    }
  }

  // ---------- picker: saved documents as toggle chips (compose, templates, apply popups) ----------
  // options: { onChange(ids), allowUpload, emptyText, labelledBy }. Returns { get, set }.
  function picker(container, { onChange, allowUpload = true, emptyText = 'No saved documents yet.', labelledBy = '' } = {}) {
    let selected = [];
    const msg = document.createElement('div');
    const box = document.createElement('div');
    box.className = 'doc-chips';
    box.setAttribute('role', 'group');
    if (labelledBy) box.setAttribute('aria-labelledby', labelledBy); else box.setAttribute('aria-label', 'Saved documents');
    msg.className = 'field-msg';
    container.replaceChildren(box, msg);

    function render() {
      selected = keepKnown(selected);
      const docs = list || [];
      const star = defaultId();
      const chips = docs.map((doc) => {
        const on = selected.includes(doc.id);
        return `<button type="button" class="chip-btn doc-chip" aria-pressed="${on}" data-doc="${esc(doc.id)}" data-tip="${esc(`${doc.name} · ${fmtSize(doc.size)}${doc.id === star ? ' · default' : ''}`)}">${icon(on ? 'check' : 'file')}<span>${esc(doc.name)}</span></button>`;
      }).join('');
      const empty = list === null ? '<span class="muted small">Loading your documents…</span>' : docs.length ? '' : `<span class="muted small">${esc(emptyText)}</span>`;
      const canUpload = allowUpload && list !== null && docs.length < MAX_DOCUMENTS;
      box.innerHTML = chips + empty + (canUpload ? uploadControl(docs.length ? 'Add' : 'Upload resume', 'xs') : '');
    }
    box.addEventListener('click', (event) => {
      const chip = event.target.closest('[data-doc]');
      if (!chip) return;
      const id = chip.dataset.doc;
      selected = selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id];
      render();
      if (onChange) onChange(get());
    });
    box.addEventListener('change', (event) => {
      if (!event.target.matches('[data-doc-upload] input')) return;
      event.stopPropagation(); // the compose form saves drafts on change
      uploadFrom(event.target, msg, (doc) => { selected = [...selected, doc.id]; render(); if (onChange) onChange(get()); });
    });
    document.addEventListener('docs:changed', () => {
      const before = selected.join();
      render();
      if (onChange && before !== selected.join()) onChange(get());
    });
    const get = () => keepKnown(selected);
    render();
    return {
      get,
      set(ids) { selected = [...new Set(Array.isArray(ids) ? ids : [])]; render(); },
      element: box,
    };
  }

  // ---------- manager: list with upload, delete and default star (Job finder → Setup) ----------
  function manager(container) {
    container.innerHTML = `
      <ul class="file-list doc-list" aria-live="polite"></ul>
      <div class="doc-manage-foot"><span class="doc-upload-slot"></span><span class="muted small doc-count"></span></div>
      <div class="field-msg" role="status"></div>`;
    const ul = container.querySelector('.doc-list');
    const msg = container.querySelector('.field-msg');
    function render() {
      const docs = list || [];
      const star = defaultId();
      ul.innerHTML = list === null ? '<li class="muted small">Loading…</li>' : docs.map((doc) => `
        <li>${icon('file')}<span class="name" data-tip="${esc(doc.name)}">${esc(doc.name)}</span>
          <span class="size">${esc(fmtSize(doc.size))}<span class="hide-sm"> · ${esc(formatDate(doc.createdAt))}</span></span>
          <button type="button" class="icon-btn xs doc-star ${doc.id === star ? 'on' : ''}" data-star="${esc(doc.id)}" aria-pressed="${doc.id === star}" aria-label="${doc.id === star ? `${esc(doc.name)} is your default` : `Make ${esc(doc.name)} the default`}" data-tip="${doc.id === star ? 'Default – attached automatically when you apply' : 'Make default'}" data-tip-pos="left">${icon('star')}</button>
          <button type="button" class="icon-btn xs" data-del="${esc(doc.id)}" aria-label="Delete ${esc(doc.name)}" data-tip="Delete" data-tip-pos="left">${icon('trash')}</button>
        </li>`).join('');
      if (list !== null && !docs.length) ul.innerHTML = '<li class="doc-empty muted small">No documents yet. Upload your resume once – it is attached automatically when you apply by email.</li>';
      container.querySelector('.doc-upload-slot').innerHTML = docs.length < MAX_DOCUMENTS ? uploadControl(docs.length ? 'Upload another' : 'Upload resume', 'sm') : '';
      container.querySelector('.doc-count').textContent = `${docs.length} of ${MAX_DOCUMENTS} · PDF, DOC or DOCX, max 5 MB`;
    }
    container.addEventListener('change', (event) => {
      if (event.target.matches('[data-doc-upload] input')) uploadFrom(event.target, msg);
    });
    container.addEventListener('click', async (event) => {
      const starBtn = event.target.closest('[data-star]');
      if (starBtn) { setDefault(starBtn.dataset.star); return; }
      const delBtn = event.target.closest('[data-del]');
      if (!delBtn) return;
      const doc = byId(delBtn.dataset.del);
      if (!doc || !confirm(`Delete "${doc.name}"? Templates that attach it will stop attaching it.`)) return;
      delBtn.disabled = true;
      try {
        await remove(doc.id);
        ES().toast(`Deleted "${doc.name}".`);
      } catch (err) {
        delBtn.disabled = false;
        window.UI.showFormMessage(msg, err.message);
      }
    });
    document.addEventListener('docs:changed', render);
    render();
  }

  // Signed in: load the list. Signed out: forget it.
  document.addEventListener('es:me', () => { load(true).catch(() => { /* views show the empty state */ }); });
  document.addEventListener('es:logout', () => { request += 1; list = null; pending = null; notify(); });

  window.Docs = { load, upload, remove, defaultId, setDefault, namesOf, keepKnown, picker, manager, fmtSize, MAX_DOCUMENTS };
})();
