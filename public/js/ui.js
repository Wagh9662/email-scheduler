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
  // Focus moves into the popup, Tab stays inside it, and focus goes back to the opener on close.
  // The page behind is locked (class on <html>, so it also works where <body> is not the scroller).
  const openModals = [];
  const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  const focusables = (root) => [...root.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement);
  function openModal(modal, { beforeClose } = {}) {
    if (!modal || openModals.some((entry) => entry.modal === modal)) return;
    openModals.push({ modal, beforeClose, opener: document.activeElement });
    modal.classList.remove('hidden');
    document.documentElement.classList.add('modal-open');
    const first = modal.querySelector('input:not([readonly]):not([type=hidden]):not([type=file]):not([type=checkbox]):not([type=radio]), select, textarea');
    setTimeout(() => {
      if (modal.contains(document.activeElement)) return;
      // Phones: don't pop the keyboard up over the popup straight away – focus the card itself.
      const card = modal.querySelector('.modal-card') || modal;
      if (!card.hasAttribute('tabindex')) card.setAttribute('tabindex', '-1');
      const target = first && !window.matchMedia('(hover: none)').matches ? first : card;
      target.focus({ preventScroll: true });
    }, 30);
  }
  function closeModal(modal, force = false) {
    const index = openModals.findIndex((entry) => entry.modal === modal);
    if (index === -1) return true;
    const { beforeClose, opener } = openModals[index];
    if (!force && beforeClose && beforeClose() === false) return false;
    openModals.splice(index, 1);
    modal.classList.add('hidden');
    if (!openModals.length) document.documentElement.classList.remove('modal-open');
    if (opener && typeof opener.focus === 'function' && document.contains(opener) && opener.offsetParent !== null) opener.focus({ preventScroll: true });
    return true;
  }
  document.addEventListener('keydown', (event) => {
    const top = openModals[openModals.length - 1];
    if (event.key !== 'Tab' || !top) return;
    const items = focusables(top.modal);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (!top.modal.contains(document.activeElement)) { event.preventDefault(); first.focus(); }
    else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  });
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
    field.querySelectorAll('input, select, textarea').forEach((input) => (message ? input.setAttribute('aria-invalid', 'true') : input.removeAttribute('aria-invalid')));
    const msg = field.querySelector('.field-msg');
    if (msg) { msg.textContent = message || ''; msg.className = 'field-msg' + (message ? ' err' : ''); }
  }
  function clearFieldErrors(root) {
    root.querySelectorAll('.has-error').forEach((field) => field.classList.remove('has-error'));
    root.querySelectorAll('[aria-invalid]').forEach((input) => input.removeAttribute('aria-invalid'));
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
