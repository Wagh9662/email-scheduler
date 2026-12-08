/* Shared UI helpers used by every script on the page (loaded first). */
(() => {
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const icon = (name, cls = '') => `<svg class="i ${cls}"><use href="#i-${name}"/></svg>`;

  // ---------- password rules (same as the server; labels can come from /api/config) ----------
  const RULE_TESTS = {
    length: (p) => p.length >= 8,
    upper: (p) => /[A-Z]/.test(p),
    lower: (p) => /[a-z]/.test(p),
    number: (p) => /\d/.test(p),
    special: (p) => /[^A-Za-z0-9]/.test(p),
  };
  let passwordRules = [
    { id: 'length', label: 'Minimum 8 Characters' },
    { id: 'upper', label: 'Uppercase' },
    { id: 'lower', label: 'Lowercase' },
    { id: 'number', label: '1 Numeric Number' },
    { id: 'special', label: '1 Special Character' },
  ];
  function setPasswordRules(rules) {
    if (Array.isArray(rules) && rules.length) passwordRules = rules.filter((rule) => RULE_TESTS[rule.id]);
  }
  const unmetRules = (password) => passwordRules.filter((rule) => !RULE_TESTS[rule.id](String(password || '')));

  // Live checklist under a password box: each rule gets a tick when met.
  function mountPasswordChecklist(listEl, inputEl) {
    const render = () => {
      const missing = new Set(unmetRules(inputEl.value).map((rule) => rule.id));
      listEl.innerHTML = passwordRules.map((rule) =>
        `<li class="${missing.has(rule.id) ? '' : 'met'}">${icon('check')}${esc(rule.label)}</li>`).join('');
    };
    inputEl.addEventListener('input', render);
    render();
    return render;
  }

  // ---------- show / hide password buttons (any element with data-eye="<inputId>") ----------
  document.addEventListener('click', (event) => {
    const button = event.target.closest('[data-eye]');
    if (!button) return;
    const input = document.getElementById(button.dataset.eye);
    if (!input) return;
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    button.classList.toggle('on', show);
    button.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  });

  // ---------- modals: one helper for every popup ----------
  // Close by [data-close] buttons, a click on the backdrop or Escape. `beforeClose` may return false to keep it open.
  const openModals = [];
  function openModal(modal, { beforeClose } = {}) {
    if (!modal || openModals.some((entry) => entry.modal === modal)) return;
    openModals.push({ modal, beforeClose });
    modal.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    const first = modal.querySelector('input:not([readonly]):not([type=hidden]), select, textarea');
    if (first) setTimeout(() => first.focus(), 30);
  }
  function closeModal(modal, force = false) {
    const index = openModals.findIndex((entry) => entry.modal === modal);
    if (index === -1) return true;
    const { beforeClose } = openModals[index];
    if (!force && beforeClose && beforeClose() === false) return false;
    openModals.splice(index, 1);
    modal.classList.add('hidden');
    if (!openModals.length) document.body.style.overflow = '';
    return true;
  }
  // Logout or an expired session: close everything, without "discard changes?" prompts.
  function closeAllModals() {
    [...openModals].reverse().forEach((entry) => closeModal(entry.modal, true));
  }
  document.addEventListener('click', (event) => {
    const top = openModals[openModals.length - 1];
    if (!top) return;
    if (event.target === top.modal || event.target.closest('[data-close]')?.closest('.modal') === top.modal) closeModal(top.modal);
  });
  document.addEventListener('keydown', (event) => {
    const top = openModals[openModals.length - 1];
    if (event.key === 'Escape' && top) closeModal(top.modal);
  });

  // ---------- inline field errors (container id "f-<name>" holding a .field-msg) ----------
  function setFieldError(name, message) {
    const field = document.getElementById(`f-${name}`);
    if (!field) return;
    field.classList.toggle('has-error', !!message);
    const msg = field.querySelector('.field-msg');
    if (msg) { msg.textContent = message || ''; msg.className = 'field-msg' + (message ? ' err' : ''); }
  }
  function clearFieldErrors(root) {
    root.querySelectorAll('.has-error').forEach((field) => field.classList.remove('has-error'));
    root.querySelectorAll('.field-msg.err').forEach((msg) => { msg.textContent = ''; msg.className = 'field-msg'; });
  }
  function showFormMessage(el, text, type = 'err') {
    el.textContent = text || '';
    el.className = 'field-msg' + (text ? ` ${type}` : '');
  }

  const formatDate = (value) => (value ? new Date(value).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—');
  function debounce(fn, ms) {
    let timer = null;
    return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), ms); };
  }

  window.UI = {
    esc, icon, setPasswordRules, unmetRules, mountPasswordChecklist,
    openModal, closeModal, closeAllModals, setFieldError, clearFieldErrors, showFormMessage, formatDate, debounce,
  };
})();
