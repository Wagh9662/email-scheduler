/* Email Scheduler – front end */
(() => {
  const API = String(window.API_BASE || '').replace(/\/+$/, '');
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const { icon, esc } = window.UI;
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;

  let token = localStorage.getItem('es_token') || '';
  let cfg = { authEnabled: true, maxFiles: 10, maxTotalMB: 10, maxRecipients: 1000, maxTogether: 50 };
  let me = null; // { user, emailConfigured, senders, defaultName } from /api/me
  let started = false;
  const PUBLIC_PATHS = ['/api/login', '/api/register', '/api/config'];
  // Browser data that belongs to one account; cleared when a different account signs in on this device.
  const USER_SCOPED_KEYS = ['es_history_v1', 'es_draft_v1', 'es_saved_templates_v1', 'es_from', 'es_job_profile', 'es_wa_phone'];

  // ================= API =================
  let session = 0; // bumped on logout: answers to older requests are dropped
  async function api(path, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (token) headers.Authorization = 'Bearer ' + token;
    const started = session;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    let res;
    try {
      res = await fetch(API + path, { ...opts, headers, signal: controller.signal });
    } catch (err) {
      throw new Error(err && err.name === 'AbortError'
        ? 'The server is waking up or slow. Please try again in a moment.'
        : 'Cannot reach the server. Check your internet connection.');
    } finally {
      clearTimeout(timer);
    }
    if (started !== session) throw new Error('Signed out.');
    let data = null;
    try { data = await res.json(); } catch { /* not json */ }
    if (res.status === 401 && !PUBLIC_PATHS.includes(path)) {
      logout();
      throw new Error('Session expired. Please log in again.');
    }
    if (!res.ok) {
      const e = new Error((data && data.error) || `Request failed (${res.status})`);
      e.data = data;
      throw e;
    }
    return data;
  }

  // ================= Tooltip =================
  const tip = document.createElement('div');
  tip.id = 'tooltip';
  document.body.appendChild(tip);
  let tipTarget = null;
  function placeTip(el) {
    const r = el.getBoundingClientRect();
    const t = tip.getBoundingClientRect();
    let top, left;
    if (el.dataset.tipPos === 'left') {
      top = r.top + r.height / 2 - t.height / 2;
      left = r.left - t.width - 8;
    } else {
      top = r.top - t.height - 8;
      left = r.left + r.width / 2 - t.width / 2;
      if (top < 6) top = r.bottom + 8;
    }
    left = Math.max(6, Math.min(left, window.innerWidth - t.width - 6));
    tip.style.top = top + 'px';
    tip.style.left = left + 'px';
  }
  document.addEventListener('mouseover', (e) => {
    const el = e.target.closest('[data-tip]');
    if (el === tipTarget) return;
    tipTarget = el;
    if (!el || !el.dataset.tip) { tip.classList.remove('show'); return; }
    tip.textContent = el.dataset.tip;
    placeTip(el);
    tip.classList.add('show');
  });
  document.addEventListener('scroll', () => { tip.classList.remove('show'); tipTarget = null; }, true);
  // Phones have no hover: tapping an (i) icon or a flagged chip shows its tip for a few seconds.
  let tipTimer = null;
  document.addEventListener('click', (e) => {
    const el = e.target.closest('.tip-icon, .chip.bad, .badge, .pill');
    clearTimeout(tipTimer);
    if (el && el.dataset.tip && window.matchMedia('(hover: none)').matches) {
      tipTarget = el;
      tip.textContent = el.dataset.tip;
      tip.classList.add('show');
      placeTip(el);
      tipTimer = setTimeout(() => { tip.classList.remove('show'); tipTarget = null; }, 3500);
      return;
    }
    tip.classList.remove('show'); tipTarget = null;
  });

  // ================= Toast =================
  function toast(msg, type = 'ok', ms = 4500) {
    const el = document.createElement('div');
    el.className = 'toast ' + type;
    if (type === 'err') el.setAttribute('role', 'alert');
    el.innerHTML = icon(type === 'ok' ? 'check' : type === 'warn' ? 'info' : 'alert') + `<div>${esc(msg)}</div>`;
    $('#toasts').appendChild(el);
    setTimeout(() => el.remove(), ms);
  }

  // ================= Sign in / create account =================
  function setToken(newToken) {
    token = newToken || '';
    if (token) localStorage.setItem('es_token', token);
    else localStorage.removeItem('es_token');
  }
  function logout() {
    setToken('');
    session += 1;
    me = null;
    clearInterval(waTimer);
    jobs = []; jobsKey = ''; usage = null; wa = { status: 'disconnected' }; waRenderKey = ''; pair = null;
    $('#jobs').innerHTML = '';
    $('#tabs').innerHTML = '';
    document.dispatchEvent(new CustomEvent('es:logout'));
    showLogin();
  }
  function showLogin() {
    window.UI.closeAllModals();
    switchAuthTab('login'); // after a sign-up, logging out should not land on "Create account" again
    $('#appView').classList.add('hidden');
    $('#loginView').classList.remove('hidden');
    $('#lgPass').value = '';
    setTimeout(() => $('#lgUser').focus(), 50);
  }
  function switchAuthTab(tab) {
    const isRegister = tab === 'register' && cfg.registrationOpen;
    $$('[data-auth-tab]').forEach((button) => {
      const on = button.dataset.authTab === (isRegister ? 'register' : 'login');
      button.classList.toggle('active', on);
      button.setAttribute('aria-pressed', String(on));
    });
    $('#loginForm').classList.toggle('hidden', isRegister);
    $('#registerForm').classList.toggle('hidden', !isRegister);
    $('#authSubtitle').textContent = isRegister ? 'Create your account with the invite code you received.' : 'Log in to schedule and send emails.';
  }
  $$('[data-auth-tab]').forEach((button) => button.addEventListener('click', () => switchAuthTab(button.dataset.authTab)));
  const refreshRegisterRules = window.UI.mountPasswordChecklist($('#rgRules'), $('#rgPass'));

  // Loads the signed-in account. A different account than last time on this device gets a clean slate.
  async function enterApp() {
    try {
      me = await api('/api/me');
    } catch (err) {
      if (token) toast(err.message, 'err');
      return;
    }
    const previousUid = localStorage.getItem('es_uid');
    if (previousUid !== me.user.id) {
      const keepLegacy = !previousUid && me.user.role === 'superadmin'; // data from the single-user version was the admin's
      const hadData = !keepLegacy && USER_SCOPED_KEYS.some((key) => localStorage.getItem(key) !== null);
      if (!keepLegacy) USER_SCOPED_KEYS.forEach((key) => localStorage.removeItem(key));
      localStorage.setItem('es_uid', me.user.id);
      if (hadData) { location.reload(); return; } // other scripts already read the previous account's data
    }
    setupSenders();
    document.dispatchEvent(new CustomEvent('es:me', { detail: me }));
    showApp();
  }
  async function refreshMe() {
    me = await api('/api/me');
    setupSenders();
    document.dispatchEvent(new CustomEvent('es:me', { detail: me }));
    checkSmtp();
    loadUsage();
    return me;
  }

  async function submitAuth({ path, payload, button, messageEl }) {
    window.UI.showFormMessage(messageEl, '');
    button.disabled = true;
    try {
      const data = await api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      setToken(data.token);
      await enterApp();
      return true;
    } catch (err) {
      window.UI.showFormMessage(messageEl, err.message);
      return false;
    } finally {
      button.disabled = false;
    }
  }
  function showApp() {
    $('#loginView').classList.add('hidden');
    $('#appView').classList.remove('hidden');
    if (!started) {
      started = true;
      setInterval(() => { if (token && !document.hidden) loadJobs(); }, 10000);
      setInterval(updateWhenPreview, 30000);
      document.addEventListener('visibilitychange', () => { if (token && !document.hidden) loadJobs(); });
    }
    loadJobs();
    checkSmtp();
    if (channel === 'whatsapp') setChannel('whatsapp');
  }
  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = $('#lgUser').value.trim();
    const password = $('#lgPass').value;
    if (!username || !password) { window.UI.showFormMessage($('#loginMsg'), 'Enter your email (or username) and password.'); return; }
    if (await submitAuth({ path: '/api/login', payload: { username, password }, button: $('#loginBtn'), messageEl: $('#loginMsg') })) $('#lgPass').value = '';
  });
  $('#registerForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const messageEl = $('#registerMsg');
    const name = $('#rgName').value.trim();
    const email = $('#rgEmail').value.trim().toLowerCase();
    const password = $('#rgPass').value;
    const invite = $('#rgInvite').value.trim();
    const problem = name.length < 2 ? 'Enter your name (at least 2 letters).'
      : !isValidEmail(email) ? 'Enter a valid email address.'
        : window.UI.unmetRules(password).length ? 'Your password does not meet all the rules below it.'
          : password !== $('#rgPass2').value ? 'The two passwords do not match.'
            : !invite ? 'Enter the invite code you received.' : '';
    if (problem) { window.UI.showFormMessage(messageEl, problem); return; }
    const ok = await submitAuth({ path: '/api/register', payload: { name, email, password, invite }, button: $('#registerBtn'), messageEl });
    if (ok) {
      sessionStorage.removeItem(INVITE_KEY);
      $('#rgInvitedBy').classList.add('hidden');
      ['#rgName', '#rgEmail', '#rgPass', '#rgPass2', '#rgInvite'].forEach((selector) => { $(selector).value = ''; });
      refreshRegisterRules();
    }
  });

  // ================= Email validation =================
  const EMAIL_RE = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24}$/;
  const isValidEmail = (e) => e.length <= 254 && e.split('@')[0].length <= 64 && EMAIL_RE.test(e);
  const TYPOS = {
    'gmial.com': 'gmail.com', 'gamil.com': 'gmail.com', 'gmai.com': 'gmail.com', 'gmal.com': 'gmail.com', 'gnail.com': 'gmail.com',
    'gmail.co': 'gmail.com', 'gmail.con': 'gmail.com', 'gmail.cm': 'gmail.com', 'gmail.om': 'gmail.com', 'gmaill.com': 'gmail.com', 'gmail.comm': 'gmail.com',
    'yahooo.com': 'yahoo.com', 'yaho.com': 'yahoo.com', 'yahoo.con': 'yahoo.com', 'yahho.com': 'yahoo.com',
    'hotmial.com': 'hotmail.com', 'hotmal.com': 'hotmail.com', 'hotmail.con': 'hotmail.com', 'hotmai.com': 'hotmail.com',
    'outlok.com': 'outlook.com', 'outlook.con': 'outlook.com', 'outloo.com': 'outlook.com', 'otlook.com': 'outlook.com',
    'rediffmail.con': 'rediffmail.com', 'redifmail.com': 'rediffmail.com', 'icloud.con': 'icloud.com', 'iclod.com': 'icloud.com',
  };
  function classify(email) {
    if (!email.includes('@')) return { status: 'bad', reason: 'Missing "@" – not an email address' };
    if (!isValidEmail(email)) return { status: 'bad', reason: 'Invalid email format' };
    const domain = email.split('@')[1];
    if (TYPOS[domain]) {
      const fix = email.split('@')[0] + '@' + TYPOS[domain];
      return { status: 'typo', fix, reason: `Possible typo. Did you mean ${fix}? Click to fix.` };
    }
    return { status: 'ok' };
  }
  const cleanToken = (s) => s.trim().replace(/^[<"'(\[]+|[>"')\].]+$/g, '').toLowerCase();
  function extractEmails(text) {
    if (text.includes('@')) {
      const m = text.match(/[^\s,;<>"'()[\]]+@[^\s,;<>"'()[\]]+/g) || [];
      return m.map(cleanToken).filter(Boolean);
    }
    return text.split(/[\s,;]+/).map(cleanToken).filter(Boolean);
  }

  // ================= Phone numbers (WhatsApp) =================
  function normalizePhone(raw) {
    let s = String(raw || '').trim();
    const plus = s.startsWith('+');
    s = s.replace(/[\s\-().]/g, '').replace(/^\+/, '');
    if (s.startsWith('00')) s = s.slice(2);
    if (!/^\d+$/.test(s)) return null;
    const cc = String(cfg.waDefaultCountryCode || '91');
    if (!plus) {
      if (s.length === 11 && s.startsWith('0')) s = cc + s.slice(1);
      else if (s.length === 10) s = cc + s;
    }
    if (s.length < 11 || s.length > 15) return null;
    return s;
  }
  function extractPhones(text) {
    return text.split(/[,;\n\r\t]+/).map((s) => s.trim()).filter(Boolean);
  }

  // ================= Chip fields (To / CC / BCC / WhatsApp numbers) =================
  const FIELD_LABEL = { to: 'To', cc: 'CC', bcc: 'BCC', phones: 'numbers' };
  const chips = { to: [], cc: [], bcc: [], phones: [] }; // [{email(value), status, reason, fix}]
  const isPhoneField = (f) => f === 'phones';

  function whereIs(value, field) {
    const group = isPhoneField(field) ? ['phones'] : ['to', 'cc', 'bcc'];
    for (const f of group) if (chips[f].some((c) => c.email === value)) return f;
    return null;
  }
  function makeChip(field, raw) {
    if (!isPhoneField(field)) return { email: raw, ...classify(raw) };
    const n = normalizePhone(raw);
    if (!n) return { email: raw, label: raw, status: 'bad', reason: 'Invalid number. Use 10 digits, or + and country code.' };
    return { email: n, label: '+' + n, status: 'ok' };
  }
  function addEmails(field, list, { announce = true } = {}) {
    let added = 0; const dups = []; let bad = 0;
    for (const raw of list) {
      const c = makeChip(field, raw);
      const where = whereIs(c.email, field);
      if (where) { dups.push({ email: c.label || c.email, where }); continue; }
      if (c.status !== 'ok') bad++;
      chips[field].push(c);
      added++;
    }
    renderChips(field);
    clearError(field);
    if (announce && (dups.length || list.length > 1)) {
      const parts = [];
      if (added) parts.push(`${added} added`);
      if (dups.length) {
        const sample = dups.slice(0, 3).map((d) => `${d.email}${d.where !== field ? ' (in ' + FIELD_LABEL[d.where] + ')' : ''}`).join(', ');
        parts.push(`${dups.length} duplicate${dups.length > 1 ? 's' : ''} skipped: ${sample}${dups.length > 3 ? '…' : ''}`);
      }
      if (bad) parts.push(`${bad} need${bad > 1 ? '' : 's'} fixing (red/yellow)`);
      setMsg(field, parts.join(' · '), dups.length || bad ? 'warn' : 'ok');
    }
    return { added, dups: dups.length, bad };
  }
  function renderChips(field) {
    const box = $(`.chip-box[data-field="${field}"]`);
    const input = $('.chip-input', box);
    $$('.chip', box).forEach((c) => c.remove());
    const frag = document.createDocumentFragment();
    chips[field].forEach((c, i) => {
      const el = document.createElement('span');
      el.className = 'chip ' + (c.status === 'ok' ? '' : c.status);
      el.dataset.idx = i;
      if (c.reason) el.dataset.tip = c.reason;
      el.innerHTML = (c.status === 'bad' ? icon('alert') : c.status === 'typo' ? icon('info') : '') +
        `<span class="txt">${esc(c.label || c.email)}</span><button type="button" data-remove="${i}" aria-label="Remove ${esc(c.label || c.email)}">${icon('x')}</button>`;
      frag.appendChild(el);
    });
    box.insertBefore(frag, input);
    const n = chips[field].length;
    const problems = chips[field].filter((c) => c.status !== 'ok').length;
    const noun = isPhoneField(field) ? 'number' : 'recipient';
    $(`#${field}-count`).textContent = field === 'to' || field === 'phones' || n
      ? `${n} ${noun}${n === 1 ? '' : 's'}${problems ? ` · ${problems} to fix` : ''}` : '';
    updateSeparateLock();
    updateSummary();
  }
  function commitInput(field) {
    const input = $(`#${field}-input`);
    const text = input.value;
    if (!text.trim()) return;
    input.value = '';
    addEmails(field, isPhoneField(field) ? extractPhones(text) : extractEmails(text));
  }

  for (const field of ['to', 'cc', 'bcc', 'phones']) {
    const box = $(`.chip-box[data-field="${field}"]`);
    const input = $(`#${field}-input`);
    box.addEventListener('click', (e) => {
      const rm = e.target.closest('[data-remove]');
      if (rm) {
        chips[field].splice(Number(rm.dataset.remove), 1);
        renderChips(field); clearError(field);
        return;
      }
      const chip = e.target.closest('.chip.typo');
      if (chip) {
        const c = chips[field][Number(chip.dataset.idx)];
        const where = whereIs(c.fix, field);
        if (where) {
          chips[field].splice(Number(chip.dataset.idx), 1);
          setMsg(field, `${c.fix} is already in ${FIELD_LABEL[where]} – removed the duplicate.`, 'warn');
        } else {
          Object.assign(c, { email: c.fix, ...classify(c.fix), reason: undefined, fix: undefined });
          setMsg(field, `Fixed to ${c.email}`, 'ok');
        }
        renderChips(field);
        return;
      }
      input.focus();
    });
    input.addEventListener('keydown', (e) => {
      const keys = isPhoneField(field) ? ['Enter', ',', ';'] : ['Enter', ',', ';', ' '];
      if (keys.includes(e.key) || (e.key === 'Tab' && input.value.trim())) {
        if (e.key === 'Enter' || input.value.trim()) e.preventDefault();
        commitInput(field);
      } else if (e.key === 'Backspace' && !input.value && chips[field].length) {
        const last = chips[field].pop();
        renderChips(field);
        input.value = last.email;
        e.preventDefault();
      }
    });
    input.addEventListener('paste', (e) => {
      const text = (e.clipboardData || window.clipboardData).getData('text');
      if (!text) return;
      e.preventDefault();
      addEmails(field, isPhoneField(field) ? extractPhones(input.value + '\n' + text) : extractEmails(input.value + ' ' + text));
      input.value = '';
    });
    input.addEventListener('blur', () => commitInput(field));
  }
  $$('[data-clear]').forEach((b) => b.addEventListener('click', () => {
    const f = b.dataset.clear;
    if (chips[f].length > 5 && !confirm(`Remove all ${chips[f].length} addresses from ${FIELD_LABEL[f]}?`)) return;
    chips[f] = []; renderChips(f); clearError(f);
  }));
  $('#csvInput').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { toast('That file is too large (max 5 MB).', 'err'); return; }
    let text;
    try { text = await file.text(); } catch { toast(`Could not read ${file.name}.`, 'err'); return; }
    const found = extractEmails(text).filter((x) => x.includes('@'));
    if (!found.length) { toast(`No email addresses found in ${file.name}.`, 'warn'); return; }
    const r = addEmails('to', found);
    toast(`${file.name}: ${r.added} added${r.dups ? `, ${r.dups} duplicates skipped` : ''}${r.bad ? `, ${r.bad} need fixing` : ''}.`, r.bad ? 'warn' : 'ok');
  });

  $('#phoneCsvInput').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { toast('That file is too large (max 5 MB).', 'err'); return; }
    let text;
    try { text = await file.text(); } catch { toast(`Could not read ${file.name}.`, 'err'); return; }
    const found = text.match(/\+?\d[\d\s\-().]{8,}\d/g) || [];
    if (!found.length) { toast(`No phone numbers found in ${file.name}.`, 'warn'); return; }
    const r = addEmails('phones', found.map((s) => s.trim()));
    toast(`${file.name}: ${r.added} numbers added${r.dups ? `, ${r.dups} duplicates skipped` : ''}${r.bad ? `, ${r.bad} invalid` : ''}.`, r.bad ? 'warn' : 'ok');
  });

  // ================= Channel (Email / WhatsApp) =================
  let channel = 'email';
  let waTimer = null;
  function setChannel(ch) {
    channel = ch;
    $$('[data-channel]').forEach((b) => { b.classList.toggle('active', b.dataset.channel === ch); b.setAttribute('aria-pressed', String(b.dataset.channel === ch)); });
    $('#emailOnly').classList.toggle('hidden', ch !== 'email');
    $('#waOnly').classList.toggle('hidden', ch !== 'whatsapp');
    $('#htmlToggle').classList.toggle('hidden', ch !== 'email');
    $('#f-documentIds').classList.toggle('hidden', ch !== 'email');
    body.placeholder = ch === 'whatsapp' ? 'Hi, please find my resume attached…' : 'Write your message…';
    setMode(mode);
    updateSummary();
    clearInterval(waTimer);
    if (ch === 'whatsapp') { loadWaStatus(); waTimer = setInterval(pollWa, 3000); }
  }
  // Every 3 s while linking, every 30 s once linked; never while the tab is hidden or a request is running.
  let waBusy = false;
  let waLastPoll = 0;
  function pollWa() {
    if (document.hidden || waBusy || !token) return;
    if (wa.status === 'connected' && Date.now() - waLastPoll < 30000) return;
    loadWaStatus();
  }
  $$('[data-channel]').forEach((b) => b.addEventListener('click', () => setChannel(b.dataset.channel)));

  let wa = { status: 'disconnected' };
  let waRequest = 0;
  async function loadWaStatus() {
    const id = ++waRequest;
    waBusy = true;
    waLastPoll = Date.now();
    let next;
    try { next = await api('/api/wa/status'); } catch (e) { next = { status: 'error', error: e.message }; } finally { if (id === waRequest) waBusy = false; }
    if (id !== waRequest || !token) return; // a newer answer is on its way, or signed out
    wa = next;
    renderWa();
  }
  // Linking method: scan a QR (app open on a computer) or a pairing code (app open on the same phone as WhatsApp).
  const onPhone = window.matchMedia('(hover: none) and (pointer: coarse)').matches || window.innerWidth < 700;
  let waMethod = onPhone ? 'phone' : 'qr';
  let pair = null; // { code, phone, at }
  let pairBusy = false;
  let waRenderKey = '';
  function renderWa(force) {
    const el = $('#waState');
    $('#waLimitTxt').textContent = wa.dailyLimit || cfg.waDailyLimit || 30;
    const linked = wa.status === 'connected';
    const key = [wa.status, waMethod, linked ? (wa.me && wa.me.id) + wa.sentToday : '', waMethod === 'qr' ? wa.qr : '',
      pair ? pair.code : '', pairBusy, wa.error || ''].join('|');
    if (!force && key === waRenderKey) return; // nothing changed – don't wipe what the user is typing
    waRenderKey = key;
    if (linked) {
      pair = null;
      el.innerHTML = `<div class="grow"><h4 class="wa-ok">${icon('check')} WhatsApp connected</h4>
        <p>Sending from <b>+${esc(wa.me ? wa.me.id : '')}</b>${wa.me && wa.me.name ? ' (' + esc(wa.me.name) + ')' : ''} · ${Number(wa.sentToday) || 0}/${Number(wa.dailyLimit) || 0} sent today</p></div>
        <button type="button" class="btn ghost sm danger-btn" id="waLogout" data-tip="Unlink this WhatsApp from the tool">${icon('logout')} Disconnect</button>`;
      return;
    }
    const tabs = `<div class="segmented wa-method">
        <button type="button" class="seg ${waMethod === 'qr' ? 'active' : ''}" data-wamethod="qr" data-tip="Use when this page is open on a computer">${icon('qr')} Scan QR code</button>
        <button type="button" class="seg ${waMethod === 'phone' ? 'active' : ''}" data-wamethod="phone" data-tip="Use when this page is open on the same phone as WhatsApp">${icon('phone')} Link with phone number</button>
      </div>`;
    let inner;
    if (waMethod === 'qr') {
      if (wa.status === 'qr' && /^data:image\//.test(String(wa.qr || ''))) {
        inner = `<div class="wa-state-row"><img class="wa-qr" src="${esc(wa.qr)}" alt="WhatsApp QR code" />
          <div class="grow"><h4>${icon('qr')} Scan to link WhatsApp</h4>
          <ol><li>Open WhatsApp on your phone</li><li>Tap <b>⋮ / Settings → Linked devices</b></li><li>Tap <b>Link a device</b> and scan this code</li></ol>
          <p style="margin-top:6px">The code refreshes automatically. On the same phone? Use <b>Link with phone number</b>.</p></div></div>`;
      } else if (wa.status === 'connecting') {
        inner = `<div class="grow"><h4>${icon('refresh')} Connecting to WhatsApp…</h4><p>This takes a few seconds.</p></div>`;
      } else {
        inner = `<div class="wa-state-row"><div class="grow"><h4>${icon('wa')} WhatsApp not linked</h4>
          <p>${wa.error ? esc(wa.error) : 'Link your WhatsApp by scanning a QR code with your phone.'}</p></div>
          <button type="button" class="btn wa sm" id="waConnect">${icon('qr')} Show QR code</button></div>`;
      }
    } else {
      const saved = localStorage.getItem('es_wa_phone') || '';
      inner = `<div class="grow">
          <h4>${icon('phone')} Link with your phone number</h4>
          <p>For when this page is open on the same phone as WhatsApp – no scanning needed.</p>
          <div class="pair-row">
            <input id="waPairPhone" class="input" inputmode="tel" placeholder="+91 98765 43210" value="${esc(saved)}" />
            <button type="button" class="btn wa sm" id="waGetCode" ${pairBusy ? 'disabled' : ''}>${pairBusy ? 'Getting code…' : (pair ? 'New code' : 'Get code')}</button>
          </div>
          ${pair ? `<div class="pair-code">
              <div class="code" id="waCode">${esc(pair.code)}</div>
              <button type="button" class="btn ghost sm" id="waCopyCode">${icon('copy')} Copy</button>
            </div>
            <ol>
              <li>Open <b>WhatsApp</b> on this phone</li>
              <li>Go to <b>⋮ / Settings → Linked devices → Link a device</b></li>
              <li>Tap <b>Link with phone number instead</b></li>
              <li>Enter the code above. It works for a few minutes – tap <b>New code</b> if it expires.</li>
            </ol>` : ''}
          ${wa.error ? `<p style="color:var(--err)">${esc(wa.error)}</p>` : ''}
        </div>`;
    }
    el.innerHTML = tabs + inner;
  }
  $('#waBox').addEventListener('click', async (e) => {
    const m = e.target.closest('[data-wamethod]');
    if (m) {
      waMethod = m.dataset.wamethod;
      renderWa(true);
      if (waMethod === 'qr' && wa.status !== 'qr' && wa.status !== 'connecting') return;
      return;
    }
    if (e.target.closest('#waGetCode')) {
      const phone = $('#waPairPhone').value.trim();
      if (!normalizePhone(phone)) { toast('Enter your WhatsApp number with country code, e.g. +91 98765 43210.', 'err'); $('#waPairPhone').focus(); return; }
      localStorage.setItem('es_wa_phone', phone);
      pairBusy = true; renderWa(true);
      try {
        const r = await api('/api/wa/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone }) });
        pair = { code: r.code, phone: r.phone, at: Date.now() };
      } catch (er) {
        toast(er.message, 'err');
      } finally {
        pairBusy = false; renderWa(true);
      }
      return;
    }
    if (e.target.closest('#waCopyCode') && pair) {
      try { await navigator.clipboard.writeText(pair.code.replace(/-/g, '')); toast('Code copied.'); } catch { toast('Copy failed – type the code manually.', 'warn'); }
      return;
    }
    if (e.target.closest('#waConnect')) {
      e.target.closest('#waConnect').disabled = true;
      wa = { status: 'connecting' }; renderWa();
      try { wa = await api('/api/wa/connect', { method: 'POST' }); renderWa(); } catch (er) { toast(er.message, 'err'); }
    }
    if (e.target.closest('#waLogout')) {
      if (!confirm('Disconnect WhatsApp from this tool?')) return;
      try { wa = await api('/api/wa/logout', { method: 'POST' }); renderWa(); toast('WhatsApp disconnected.'); } catch (er) { toast(er.message, 'err'); }
    }
  });

  // separate-send switch
  const separate = $('#separate');
  function totalRecipients() { return chips.to.length + chips.cc.length + chips.bcc.length; }
  function updateSeparateLock() {
    const row = separate.closest('.switch-row');
    if (totalRecipients() > cfg.maxTogether) {
      separate.checked = true; separate.disabled = true; row.classList.add('locked');
      row.dataset.tip = `More than ${cfg.maxTogether} recipients: each person must get a separate email.`;
    } else {
      separate.disabled = false; row.classList.remove('locked');
      row.dataset.tip = 'Each person gets their own email, nobody sees other addresses. Required for more than ' + cfg.maxTogether + ' recipients.';
    }
  }
  separate.addEventListener('change', updateSummary);

  // ================= Field messages =================
  function setMsg(field, text, type) {
    const el = $(`#${field}-msg`);
    if (!el) return;
    el.textContent = text || '';
    el.className = 'field-msg ' + (type || '');
  }
  function setError(field, text) {
    const f = $(`#f-${field}`);
    if (f) f.classList.add('has-error');
    setMsg(field, text, 'err');
  }
  function clearError(field) {
    const f = $(`#f-${field}`);
    if (f) f.classList.remove('has-error');
    const el = $(`#${field}-msg`);
    if (el && el.classList.contains('err')) setMsg(field, '');
  }

  // subject / body
  const subject = $('#subject');
  const body = $('#body');
  subject.addEventListener('input', () => {
    $('#subject-count').textContent = `${subject.value.length}/255`;
    clearError('subject');
    updateSummary();
  });
  body.addEventListener('input', () => clearError('body'));

  // ================= Attachments =================
  let files = [];
  const BLOCKED = ['.exe', '.bat', '.cmd', '.com', '.msi', '.scr', '.vbs', '.js', '.jse', '.wsf', '.ps1', '.jar', '.apk', '.dll', '.reg', '.hta', '.cpl', '.lnk'];
  const fmtSize = (b) => (b < 1024 ? b + ' B' : b < 1048576 ? (b / 1024).toFixed(1) + ' KB' : (b / 1048576).toFixed(2) + ' MB');
  const totalSize = () => files.reduce((s, f) => s + f.size, 0);
  function addFiles(list) {
    const errs = [];
    for (const f of list) {
      const ext = (f.name.match(/\.[^.]+$/) || [''])[0].toLowerCase();
      if (files.length >= cfg.maxFiles) { errs.push(`Max ${cfg.maxFiles} files.`); break; }
      if (BLOCKED.includes(ext)) { errs.push(`${f.name}: ${ext} files are blocked by email providers.`); continue; }
      if (!f.size) { errs.push(`${f.name} is empty.`); continue; }
      if (files.some((x) => x.name === f.name && x.size === f.size)) { errs.push(`${f.name} is already attached.`); continue; }
      if (totalSize() + f.size > cfg.maxTotalMB * 1048576) { errs.push(`${f.name}: total would exceed ${cfg.maxTotalMB} MB.`); continue; }
      files.push(f);
    }
    renderFiles();
    if (errs.length) setMsg('attachments', errs.join(' '), 'err'); else clearError('attachments');
  }
  function renderFiles() {
    $('#fileList').innerHTML = files.map((f, i) => `
      <li>${icon('file')}<span class="name" data-tip="${esc(f.name)}">${esc(f.name)}</span><span class="size">${fmtSize(f.size)}</span>
      <button type="button" class="icon-btn xs" data-file="${i}" data-tip="Remove file" data-tip-pos="left">${icon('x')}</button></li>`).join('');
    scheduleDraftSave();
    $('#files-count').textContent = files.length ? `${files.length} file${files.length > 1 ? 's' : ''} · ${fmtSize(totalSize())} / ${cfg.maxTotalMB} MB` : '';
    updateSummary();
  }
  $('#fileList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-file]');
    if (!b) return;
    files.splice(Number(b.dataset.file), 1);
    renderFiles(); clearError('attachments');
  });
  const dz = $('#dropzone');
  const fileInput = $('#fileInput');
  // The hidden <input type=file> sits inside the drop zone, so its own click bubbles back up here.
  // Without this guard every tap opened the file picker again and again (broke attachments on phones).
  fileInput.addEventListener('click', (e) => e.stopPropagation());
  dz.addEventListener('click', (e) => {
    if (e.target === fileInput) return;
    fileInput.click();
  });
  dz.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
  fileInput.addEventListener('change', () => { addFiles([...fileInput.files]); fileInput.value = ''; });
  // Saved documents ("Attach my resume"): toggle chips, sent as documentIds (email only).
  const composeDocs = window.Docs.picker($('#composeDocs'), {
    labelledBy: 'composeDocsLbl',
    emptyText: 'No saved resume yet.',
    onChange: () => { clearError('documentIds'); updateSummary(); scheduleDraftSave(); },
  });
  ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('drag'); }));
  dz.addEventListener('drop', (e) => addFiles([...e.dataTransfer.files]));

  // ================= Schedule =================
  let mode = 'later';
  const sendAt = $('#sendAt');
  const pad = (n) => String(n).padStart(2, '0');
  const toLocalInput = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const fmtDate = (d) => new Date(d).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  function fmtRel(ms) {
    const past = ms < 0; ms = Math.abs(ms);
    const m = Math.round(ms / 60000);
    let s;
    if (m < 1) s = 'less than a minute';
    else if (m < 60) s = `${m} min`;
    else if (m < 1440) s = `${Math.floor(m / 60)} h ${m % 60} min`;
    else s = `${Math.floor(m / 1440)} day${m >= 2880 ? 's' : ''} ${Math.floor((m % 1440) / 60)} h`;
    return past ? `${s} ago` : `in ${s}`;
  }
  function defaultTime() {
    const d = new Date(Date.now() + 60 * 60000);
    d.setMinutes(Math.ceil(d.getMinutes() / 5) * 5, 0, 0);
    sendAt.value = toLocalInput(d);
  }
  const REPEAT_LABEL = { daily: 'Every day', weekdays: 'Every weekday', weekly: 'Every week' };
  $('#repeat').addEventListener('change', () => {
    $('#untilWrap').classList.toggle('hidden', $('#repeat').value === 'none');
    clearError('sendAt'); updateWhenPreview();
  });
  $('#repeatUntil').addEventListener('input', () => { clearError('sendAt'); updateWhenPreview(); });
  function updateWhenPreview() {
    const el = $('#whenPreview');
    sendAt.min = toLocalInput(new Date());
    if (mode !== 'later') { el.textContent = ''; return; }
    if (!sendAt.value) { el.className = 'when-preview err'; el.innerHTML = icon('alert') + 'Choose a date and time.'; return; }
    const d = new Date(sendAt.value);
    const diff = d - Date.now();
    if (diff < -60000) {
      el.className = 'when-preview err';
      el.innerHTML = icon('alert') + `This time is in the past (${esc(fmtDate(d))}).`;
    } else {
      el.className = 'when-preview';
      const rep = $('#repeat').value;
      const until = $('#repeatUntil').value;
      const repTxt = rep === 'none' ? '' : ` · then <b>${REPEAT_LABEL[rep].toLowerCase()}</b>${until ? ` until ${esc(new Date(until + 'T23:59').toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }))}` : ''}`;
      el.innerHTML = icon('clock') + `Sends <b>${esc(fmtDate(d))}</b> · ${fmtRel(diff)}${repTxt} <span class="muted small">(${esc(tz)})</span>`;
    }
  }
  sendAt.addEventListener('input', () => { clearError('sendAt'); updateWhenPreview(); });
  $$('[data-quick]').forEach((b) => b.addEventListener('click', () => {
    const d = new Date();
    const q = b.dataset.quick;
    if (q === '1h') { d.setTime(Date.now() + 3600000); d.setSeconds(0, 0); }
    if (q === 't10' || q === 't12') { d.setDate(d.getDate() + 1); d.setHours(q === 't10' ? 10 : 12, 0, 0, 0); }
    if (q === 'mon9') { d.setDate(d.getDate() + (((8 - d.getDay()) % 7) || 7)); d.setHours(9, 0, 0, 0); }
    sendAt.value = toLocalInput(d);
    clearError('sendAt'); updateWhenPreview();
  }));
  $$('.seg[data-mode]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
  function setMode(m) {
    mode = m;
    $$('.seg[data-mode]').forEach((s) => { s.classList.toggle('active', s.dataset.mode === m); s.setAttribute('aria-selected', String(s.dataset.mode === m)); });
    $('#laterBox').classList.toggle('hidden', m !== 'later');
    const what = channel === 'whatsapp' ? 'WhatsApp' : 'email';
    $('#submitBtn').innerHTML = m === 'now' ? `${icon('send')} <span>Send ${what} now</span>` : `${icon('calendar')} <span>Schedule ${what}</span>`;
    $('#submitBtn').classList.toggle('wa', channel === 'whatsapp');
    clearError('sendAt'); updateWhenPreview();
  }

  function updateSummary() {
    const el = $('#summary');
    if (channel === 'whatsapp') {
      const p = chips.phones.length;
      if (!p) { el.textContent = ''; return; }
      const left = wa.remainingToday ?? cfg.waDailyLimit;
      const mins = Math.ceil((p * 32) / 60);
      el.innerHTML = `${icon('info')} <b>${p}</b> WhatsApp message${p > 1 ? 's' : ''}, one by one (about ${mins} min)` +
        `${files.length ? ` · ${files.length} attachment${files.length > 1 ? 's' : ''}` : ''}` +
        (p > left ? ` · <span style="color:var(--warn)">only ${left} left today – the rest continue tomorrow</span>` : '');
      return;
    }
    const n = chips.to.length;
    if (!n) { el.textContent = ''; return; }
    const savedDocs = window.Docs.namesOf(composeDocs.get());
    const attachText = (files.length ? ` · ${files.length} attachment${files.length > 1 ? 's' : ''}` : '') +
      (savedDocs.length ? ` · ${icon('clip')}<b>${esc(savedDocs.join(', '))}</b>` : '');
    const sep = separate.checked;
    const mins = sep && n > 1 ? Math.max(1, Math.ceil((n * 1.7) / 60)) : 0;
    el.innerHTML = `${icon('info')} ${sep && n > 1
      ? `<b>${n}</b> separate emails will be sent (about ${mins} min)`
      : `<b>1</b> email to <b>${n}</b> recipient${n > 1 ? 's' : ''}`}${chips.cc.length ? ` · CC ${chips.cc.length}` : ''}${chips.bcc.length ? ` · BCC ${chips.bcc.length}` : ''}${attachText}`;
    // Quota warning: each To/CC/BCC recipient uses one email from today's limit.
    if (usage && usage.email) {
      const need = n + chips.cc.length + chips.bcc.length;
      const left = usage.email.remaining;
      const today = mode === 'now' || !sendAt.value || new Date(sendAt.value).toDateString() === new Date().toDateString();
      el.innerHTML += `<br>${icon('mail')} Uses <b>${need}</b> of today's <b>${left}</b> remaining emails`;
      if (today && need > left) {
        el.innerHTML += sep && n > 1
          ? ` · <span style="color:var(--warn)">${left} go today, the other <b>${need - left}</b> continue tomorrow automatically</span>`
          : ` · <span style="color:var(--warn)">not enough left today – this email will wait and go tomorrow automatically</span>`;
      }
    }
  }

  // ================= Submit =================
  function validateWa() {
    commitInput('phones');
    const errors = [];
    if (!chips.phones.length) errors.push(['phones', 'Add at least one WhatsApp number.']);
    const bad = chips.phones.filter((c) => c.status === 'bad');
    if (bad.length) errors.push(['phones', `${bad.length} invalid number${bad.length > 1 ? 's' : ''} (red): ${bad.slice(0, 3).map((c) => c.email).join(', ')}. Remove or correct them.`]);
    if (chips.phones.length > (cfg.waMaxPerJob || 100)) errors.push(['phones', `Max ${cfg.waMaxPerJob || 100} numbers per WhatsApp job.`]);
    if (!body.value.trim()) errors.push(['body', 'Message is required.']);
    if (body.value.length > 4000) errors.push(['body', 'WhatsApp message is too long (max 4000 characters).']);
    return errors;
  }
  function validateAll() {
    if (channel === 'whatsapp') return reportErrors([...validateWa(), ...timeErrors()]);
    ['to', 'cc', 'bcc'].forEach(commitInput);
    const errors = [];
    if (!chips.to.length) errors.push(['to', 'Add at least one recipient.']);
    for (const f of ['to', 'cc', 'bcc']) {
      const bad = chips[f].filter((c) => c.status === 'bad');
      const typo = chips[f].filter((c) => c.status === 'typo');
      if (bad.length) errors.push([f, `${bad.length} invalid email${bad.length > 1 ? 's' : ''} (red): ${bad.slice(0, 3).map((c) => c.email).join(', ')}${bad.length > 3 ? '…' : ''}. Remove or correct them.`]);
      else if (typo.length) errors.push([f, `Possible typo (yellow): ${typo.slice(0, 3).map((c) => c.email).join(', ')}. Click the chip to fix it.`]);
    }
    if (totalRecipients() > cfg.maxRecipients) errors.push(['to', `Too many recipients (${totalRecipients()}). Maximum is ${cfg.maxRecipients}.`]);
    if (!subject.value.trim()) errors.push(['subject', 'Subject is required.']);
    if (!body.value.trim()) errors.push(['body', 'Message is required.']);
    return reportErrors([...errors, ...timeErrors()]);
  }
  function timeErrors() {
    if (mode !== 'later') return [];
    if (!sendAt.value || isNaN(new Date(sendAt.value))) return [['sendAt', 'Choose a date and time.']];
    if (new Date(sendAt.value) - Date.now() < -60000) return [['sendAt', 'The chosen time is in the past.']];
    const until = $('#repeatUntil').value;
    if ($('#repeat').value !== 'none' && until && new Date(until + 'T23:59:59') < new Date(sendAt.value)) {
      return [['sendAt', '"Until" date is before the first send.']];
    }
    return [];
  }
  function reportErrors(errors) {
    errors.forEach(([f, m]) => setError(f, m));
    if (errors.length) {
      const first = $(`#f-${errors[0][0]}`);
      first && first.scrollIntoView({ behavior: 'smooth', block: 'center' });
      toast(errors.length === 1 ? errors[0][1] : `Please fix ${errors.length} problems in the form.`, 'err');
    }
    return !errors.length;
  }

  $('#composeForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!validateAll()) return;
    const isWa = channel === 'whatsapp';
    const n = isWa ? chips.phones.length : chips.to.length;
    const whenTxt = mode === 'later' ? ' on ' + fmtDate(new Date(sendAt.value)) : ' now';
    if (isWa && wa.status !== 'connected' &&
        !confirm('WhatsApp is not connected yet. Schedule anyway? It will wait until you scan the QR code.')) return;
    if (n >= 20 && !confirm(`Send to ${n} ${isWa ? 'WhatsApp numbers' : 'recipients'}${!isWa && separate.checked ? ' (one email each)' : ''}${whenTxt}?`)) return;

    const fd = new FormData();
    fd.set('channel', channel);
    fd.set('body', body.value);
    if (isWa) {
      fd.set('phones', chips.phones.map((c) => c.email).join(','));
    } else {
      fd.set('to', chips.to.map((c) => c.email).join(','));
      fd.set('cc', chips.cc.map((c) => c.email).join(','));
      fd.set('bcc', chips.bcc.map((c) => c.email).join(','));
      fd.set('subject', subject.value.trim());
      fd.set('isHtml', $('#isHtml').checked ? 'true' : 'false');
      fd.set('separate', separate.checked ? 'true' : 'false');
      fd.set('fromName', $('#fromName').value.trim());
      fd.set('fromEmail', $('#fromEmail').value);
      if (composeDocs.get().length) fd.set('documentIds', JSON.stringify(composeDocs.get()));
      localStorage.setItem('es_from', JSON.stringify({ name: $('#fromName').value.trim(), email: $('#fromEmail').value }));
    }
    fd.set('sendNow', mode === 'now' ? 'true' : 'false');
    fd.set('timezone', tz);
    if (mode === 'later') {
      fd.set('sendAt', new Date(sendAt.value).toISOString());
      fd.set('repeat', $('#repeat').value);
      if ($('#repeat').value !== 'none' && $('#repeatUntil').value) {
        fd.set('repeatUntil', new Date($('#repeatUntil').value + 'T23:59:59').toISOString());
      }
    }
    files.forEach((f) => fd.append('attachments', f, f.name));

    const btn = $('#submitBtn');
    btn.disabled = true;
    try {
      const job = await api('/api/emails', { method: 'POST', body: fd });
      toast(mode === 'now' ? `Sending your ${isWa ? 'WhatsApp message' : 'email'} now.` : `Scheduled for ${fmtDate(job.sendAt)}.`);
      resetForm(true);
      loadJobs();
    } catch (err) {
      const field = err.data && err.data.field;
      if (field) { setError(field, err.message); const f = $(`#f-${field}`); f && f.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
      toast(err.message, 'err');
    } finally {
      btn.disabled = false;
    }
  });

  function resetForm(keepMode) {
    draftPaused = true;
    chips.to = []; chips.cc = []; chips.bcc = []; chips.phones = [];
    ['to', 'cc', 'bcc', 'phones'].forEach((f) => { $(`#${f}-input`).value = ''; renderChips(f); setMsg(f, ''); clearError(f); });
    subject.value = ''; body.value = ''; $('#isHtml').checked = false; separate.checked = false;
    $('#subject-count').textContent = '0/255';
    files = []; renderFiles();
    composeDocs.set([]);
    ['subject', 'body', 'attachments', 'documentIds', 'sendAt'].forEach((f) => { clearError(f); setMsg(f, ''); });
    if (!keepMode) setMode('later');
    $('#repeat').value = 'none'; $('#repeatUntil').value = ''; $('#untilWrap').classList.add('hidden');
    defaultTime(); updateWhenPreview(); updateSeparateLock(); updateSummary();
    clearError('from');
    draftPaused = false;
    clearDraft();
  }
  $('#resetBtn').addEventListener('click', () => resetForm(false));

  // ================= Sender (From) =================
  // "From" choices come from the signed-in account (its own SMTP address, or the shared senders).
  function setupSenders() {
    const sel = $('#fromEmail');
    const list = me && Array.isArray(me.senders) ? me.senders : [];
    sel.innerHTML = list.length
      ? list.map((address) => `<option value="${esc(address)}">${esc(address)}</option>`).join('')
      : '<option value="">Set up your email first</option>';
    sel.disabled = list.length <= 1;
    sel.dataset.tip = list.length
      ? (list.length === 1 ? 'Emails are sent from this address. Change it in Email configuration.' : 'Choose which verified address the email comes from.')
      : 'Open the account menu → Email configuration to add your SMTP details.';
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem('es_from') || '{}'); } catch { /* ignore */ }
    $('#fromName').value = saved.name !== undefined ? saved.name : ((me && me.defaultName) || '');
    if (saved.email && list.includes(saved.email)) sel.value = saved.email;
  }
  $('#fromName').addEventListener('input', () => {
    clearError('from');
    if (/[<>"@]/.test($('#fromName').value)) setError('from', 'Sender name cannot contain < > " or @.');
  });

  // ================= Draft (survives page refresh) =================
  const DRAFT_KEY = 'es_draft_v1';
  let draftPaused = false;
  let draftTimer = null;
  function readDraft() {
    try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); } catch { return null; }
  }
  function clearDraft() {
    clearTimeout(draftTimer);
    localStorage.removeItem(DRAFT_KEY);
    $('#draftNote').classList.add('hidden');
  }
  function saveDraft() {
    if (draftPaused) return;
    const d = {
      channel,
      to: chips.to.map((c) => c.email), cc: chips.cc.map((c) => c.email), bcc: chips.bcc.map((c) => c.email),
      phones: chips.phones.map((c) => c.label || c.email),
      subject: subject.value, body: body.value, isHtml: $('#isHtml').checked, separate: separate.checked,
      mode, sendAt: sendAt.value, repeat: $('#repeat').value, repeatUntil: $('#repeatUntil').value,
      fileNames: files.map((f) => f.name), // the files themselves cannot be kept by the browser, only their names
      documentIds: composeDocs.get(), // saved documents live on the server, so they come back with the draft
      savedAt: Date.now(),
    };
    const empty = !d.to.length && !d.cc.length && !d.bcc.length && !d.phones.length && !d.subject.trim() && !d.body.trim();
    if (empty) { clearDraft(); return; }
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify(d)); } catch { return; }
    $('#draftNote').classList.remove('hidden');
  }
  function scheduleDraftSave() {
    if (draftPaused) return;
    clearTimeout(draftTimer);
    draftTimer = setTimeout(saveDraft, 400);
  }
  $('#composeForm').addEventListener('input', scheduleDraftSave);
  $('#composeForm').addEventListener('change', scheduleDraftSave);
  $('#composeForm').addEventListener('click', (e) => { if (e.target.closest('.chip, [data-quick], .seg, [data-clear]')) scheduleDraftSave(); });
  function applyDraft(d) {
    if (!d) return;
    draftPaused = true;
    if (d.channel === 'whatsapp') setChannel('whatsapp');
    addEmails('to', d.to || [], { announce: false });
    addEmails('cc', d.cc || [], { announce: false });
    addEmails('bcc', d.bcc || [], { announce: false });
    addEmails('phones', d.phones || [], { announce: false });
    subject.value = d.subject || ''; subject.dispatchEvent(new Event('input'));
    body.value = d.body || '';
    $('#isHtml').checked = !!d.isHtml;
    composeDocs.set(d.documentIds || []);
    if (d.mode === 'now') setMode('now');
    if (d.sendAt && new Date(d.sendAt) > new Date()) sendAt.value = d.sendAt;
    if (d.repeat && d.repeat !== 'none') {
      $('#repeat').value = d.repeat;
      $('#untilWrap').classList.remove('hidden');
      $('#repeatUntil').value = d.repeatUntil || '';
    }
    separate.checked = !!d.separate;
    updateSeparateLock(); updateWhenPreview(); updateSummary();
    draftPaused = false;
    saveDraft();
    // Only warn when the draft really had attachments, and say which ones.
    const missing = (d.fileNames || []).filter(Boolean);
    if (missing.length) toast(`Your unsent draft was restored. Attach again: ${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ` +${missing.length - 3} more` : ''}`, 'warn', 8000);
  }

  // ================= Jobs list =================
  let jobs = [];
  let filter = 'all';
  const STATUS_ICON = { pending: 'clock', sending: 'send', sent: 'check', failed: 'alert', cancelled: 'x' };
  const TABS = [['all', 'All'], ['pending', 'Scheduled'], ['sent', 'Sent'], ['failed', 'Failed'], ['cancelled', 'Cancelled']];

  let jobsRequest = 0;
  let jobsKey = ''; // what is on screen now; the 10 s refresh skips the redraw when nothing changed
  async function loadJobs(spin) {
    if (spin) { const b = $('#refreshBtn'); b.classList.remove('spin'); void b.offsetWidth; b.classList.add('spin'); }
    const id = ++jobsRequest;
    try {
      const list = await api('/api/emails');
      if (id !== jobsRequest) return; // an older request answered late
      jobs = list;
      document.dispatchEvent(new CustomEvent('jobs:loaded', { detail: jobs }));
      loadUsage();
      renderJobs();
    } catch (err) {
      if (id === jobsRequest && !jobs.length && token) $('#jobs').innerHTML = `<div class="empty">${icon('alert')}${esc(err.message)}</div>`;
    }
  }
  $('#refreshBtn').addEventListener('click', () => loadJobs(true));
  $('#stopAllBtn').addEventListener('click', async () => {
    const active = jobs.filter((j) => j.status === 'pending' || j.status === 'sending').length;
    if (!active) { toast('Nothing is scheduled or sending right now.', 'warn'); return; }
    if (!confirm(`Stop all ${active} scheduled / sending job${active > 1 ? 's' : ''}? Scheduled ones will be cancelled and sending ones stop before the next recipient.`)) return;
    try {
      const r = await api('/api/emails/stop-all', { method: 'POST' });
      toast(`${r.cancelled} cancelled${r.stopping ? `, ${r.stopping} stopping` : ''}.`);
      loadJobs();
      setTimeout(loadJobs, 1500);
    } catch (err) { toast(err.message, 'err'); }
  });

  function inTab(j, t) {
    if (t === 'all') return true;
    if (t === 'pending') return j.status === 'pending' || j.status === 'sending';
    return j.status === t;
  }
  function renderJobs() {
    // "in 1 h 5 min" texts change every minute, so the minute is part of the key.
    const key = JSON.stringify([filter, Math.floor(Date.now() / 60000), jobs]);
    if (key === jobsKey) return;
    jobsKey = key;
    $('#tabs').innerHTML = TABS.map(([k, label]) =>
      `<button type="button" class="tab ${filter === k ? 'active' : ''}" data-tab="${k}" aria-pressed="${filter === k}">${label}<span class="n">${jobs.filter((j) => inTab(j, k)).length}</span></button>`).join('');
    const rank = (j) => (j.status === 'sending' ? 0 : j.status === 'pending' ? 1 : 2);
    const list = jobs.filter((j) => inTab(j, filter)).sort((a, b) =>
      rank(a) - rank(b) || (rank(a) < 2 ? Date.parse(a.sendAt) - Date.parse(b.sendAt)
        : Date.parse(b.sentAt || b.sendAt) - Date.parse(a.sentAt || a.sendAt)));
    if (!list.length) {
      $('#jobs').innerHTML = `<div class="empty">${icon('inbox')}${filter === 'all' ? 'No emails yet. Schedule your first one!' : 'Nothing here.'}</div>`;
      return;
    }
    $('#jobs').innerHTML = list.map(jobCard).join('');
  }
  function people(list, max = 3) {
    return esc(list.slice(0, max).join(', ')) + (list.length > max ? ` <b>+${list.length - max} more</b>` : '');
  }
  function jobCard(j) {
    const now = Date.now();
    const total = j.to.length;
    const done = j.done || (j.status === 'sent' ? total : 0);
    const failed = (j.failedList || []).length;
    let when;
    if (j.status === 'sent') when = `Sent ${fmtDate(j.sentAt)}`;
    else if (j.status === 'pending') when = `Sends ${fmtDate(j.sendAt)} · ${fmtRel(Date.parse(j.sendAt) - now)}`;
    else if (j.status === 'sending') when = 'Sending now…';
    else when = `Was set for ${fmtDate(j.sendAt)}`;
    const statusLabel = j.status === 'pending' ? 'scheduled' : String(j.status || '');
    const status = esc(j.status);
    const id = esc(j.id);
    const isWa = j.channel === 'whatsapp';
    const toList = isWa ? j.to.map((p) => '+' + p) : j.to;
    return `
    <div class="job ${status}">
      <div class="job-head">
        <div class="job-subj"><span class="chan ${isWa ? 'whatsapp' : 'email'}" data-tip="${isWa ? 'WhatsApp' : 'Email'}">${icon(isWa ? 'wa' : 'mail')}</span>${esc(j.subject)}${j.repeat && j.repeat !== 'none' ? `<span class="repeat-tag" data-tip="${esc(REPEAT_LABEL[j.repeat] || '')}${j.repeatUntil ? ' until ' + esc(new Date(j.repeatUntil).toLocaleDateString()) : ''} · cancel the scheduled one to stop">${icon('refresh')}${esc(REPEAT_LABEL[j.repeat] || '')} · #${Number(j.occurrence) || 1}</span>` : ''}</div>
        <span class="badge ${status}">${icon(STATUS_ICON[j.status] || 'info')}${esc(statusLabel)}</span>
      </div>
      <div class="job-row" data-tip="${esc(toList.slice(0, 30).join(', ') + (toList.length > 30 ? ' …' : ''))}">${icon(isWa ? 'phone' : 'users')}<span>To: ${people(toList)}${!isWa && j.separate && total > 1 ? ' · <i>separately</i>' : ''}</span></div>
      ${j.cc.length ? `<div class="job-row">${icon('user')}<span>CC: ${people(j.cc)}</span></div>` : ''}
      ${j.bcc.length ? `<div class="job-row">${icon('eye-off')}<span>BCC: ${people(j.bcc)}</span></div>` : ''}
      <div class="job-row">${icon('clock')}<span>${esc(when)}</span></div>
      ${j.attachments.length ? `<div class="job-row">${icon('clip')}<span>${esc(j.attachments.map((a) => a.name).join(', '))}</span></div>` : ''}
      ${(j.separate || isWa) && total > 1 && (j.status === 'sending' || done) ? `
        <div class="job-row">${icon('send')}<span><b>${Number(done) || 0}/${total}</b> sent${failed ? ` · <span style="color:var(--err)" data-tip="${esc(j.failedList.slice(0, 20).map((f) => f.email).join(', '))}">${failed} failed</span>` : ''}</span></div>
        <div class="progress"><div style="width:${Math.round(((Number(done) || 0) / total) * 100)}%"></div></div>` : ''}
      ${j.error && j.status !== 'sent' ? `<div class="job-row err">${icon('alert')}<span>${esc(j.error)}</span></div>` : ''}
      <div class="job-actions">
        ${j.status === 'pending' ? `<button class="act danger" data-act="cancel" data-id="${id}" data-tip="Cancel this scheduled email">${icon('x')}Cancel</button>` : ''}
        ${j.status === 'sending' ? `<button class="act danger" data-act="stop" data-id="${id}" data-tip="Stop before the next recipient">${icon('stop')}Stop</button>` : ''}
        <button class="act" data-act="reuse" data-id="${id}" data-tip="Copy recipients, subject and message into the form">${icon('copy')}Use again</button>
        ${!['pending', 'sending'].includes(j.status) ? `<button class="act danger" data-act="remove" data-id="${id}" data-tip="Remove from this list">${icon('trash')}Remove</button>` : ''}
      </div>
    </div>`;
  }
  $('#tabs').addEventListener('click', (e) => {
    const t = e.target.closest('[data-tab]');
    if (t) { filter = t.dataset.tab; renderJobs(); }
  });
  $('#jobs').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const j = jobs.find((x) => x.id === b.dataset.id);
    if (!j) return;
    const act = b.dataset.act;
    if (act === 'reuse' && j.channel === 'whatsapp') {
      resetForm(false);
      setChannel('whatsapp');
      addEmails('phones', j.to.map((p) => '+' + p), { announce: false });
      body.value = j.body || '';
      updateSummary();
      $('#composeForm').scrollIntoView({ behavior: 'smooth' });
      toast(j.attachments.length ? 'Copied into the form. Please add the attachments again and choose a new time.' : 'Copied into the form. Choose a new time.', j.attachments.length ? 'warn' : 'ok');
      return;
    }
    if (act === 'reuse') {
      resetForm(false);
      setChannel('email');
      addEmails('to', j.to, { announce: false });
      addEmails('cc', j.cc, { announce: false });
      addEmails('bcc', j.bcc, { announce: false });
      subject.value = j.subject; subject.dispatchEvent(new Event('input'));
      body.value = j.body || ''; $('#isHtml').checked = !!j.isHtml;
      separate.checked = !!j.separate; updateSeparateLock(); updateSummary();
      $('#composeForm').scrollIntoView({ behavior: 'smooth' });
      toast(j.attachments.length ? 'Copied into the form. Please add the attachments again and choose a new time.' : 'Copied into the form. Choose a new time.', j.attachments.length ? 'warn' : 'ok');
      return;
    }
    const q = { cancel: 'Cancel this scheduled email?', stop: 'Stop sending to the remaining recipients?', remove: 'Remove this email from the list?' }[act];
    if (!confirm(q)) return;
    try {
      b.disabled = true;
      await api('/api/emails/' + encodeURIComponent(j.id), { method: 'DELETE' });
      toast(act === 'cancel' ? 'Email cancelled.' : act === 'stop' ? 'Stopping…' : 'Removed.');
      loadJobs();
    } catch (err) { b.disabled = false; toast(err.message, 'err'); }
  });

  // ================= Daily quota (emails left today) =================
  let usage = null;
  async function loadUsage() {
    try { usage = await api('/api/usage'); } catch { return; }
    const raw = usage.email || {};
    const e = { remaining: Number(raw.remaining) || 0, dailyLimit: Number(raw.dailyLimit) || 0, sentToday: Number(raw.sentToday) || 0 };
    const pill = $('#quotaPill');
    const pct = e.dailyLimit ? Math.round((e.remaining / e.dailyLimit) * 100) : 0;
    pill.className = 'pill quota' + (e.remaining === 0 ? ' out' : pct <= 15 ? ' low' : '');
    $('#quotaText').innerHTML = `<b>${e.remaining}</b> / ${e.dailyLimit} <span class="q-long">emails left today</span><span class="q-short">left</span> <span class="quota-bar"><i style="width:${pct}%"></i></span>`;
    pill.dataset.tip = `Emails: ${e.sentToday} sent today, ${e.remaining} of ${e.dailyLimit} left (each To/CC/BCC recipient counts as 1). ` +
      `Resets at midnight (${e.timezone}).` +
      (usage.whatsapp ? ` WhatsApp: ${usage.whatsapp.remaining} of ${usage.whatsapp.dailyLimit} left today.` : '') +
      ' If the limit runs out, sending pauses and continues automatically the next day.';
    updateSummary();
  }

  // ================= SMTP status =================
  async function checkSmtp() {
    const pill = $('#smtpPill');
    try {
      const s = await api('/api/status');
      if (s.smtp === 'ok') {
        pill.className = 'pill ok'; pill.dataset.short = 'Connected'; $('#smtpText').textContent = 'Connected · ' + s.from;
        pill.dataset.tip = 'Mail server connected. Emails will be sent from ' + s.from;
      } else if (s.smtp === 'not_configured') {
        pill.className = 'pill err'; pill.dataset.short = 'Not set up'; $('#smtpText').textContent = 'Email not set up';
        pill.dataset.tip = 'Open the account menu → Email configuration to add your SMTP details.';
      } else {
        pill.className = 'pill err'; pill.dataset.short = 'Not connected'; $('#smtpText').textContent = 'Mail not connected';
        pill.dataset.tip = 'Cannot connect to your mail server: ' + (s.error || 'unknown error') + '. Check Email configuration.';
      }
    } catch (err) {
      pill.className = 'pill err'; pill.dataset.short = 'Offline'; $('#smtpText').textContent = 'Server offline';
      pill.dataset.tip = err.message;
    }
  }
  $('#smtpPill').addEventListener('click', checkSmtp);

  // ================= Bridge for saved templates (lists.js) =================
  window.ES = {
    api, toast, esc, icon, isValidEmail, setToken, logout, refreshMe,
    loadJobs: () => loadJobs(),
    getMe: () => me,
    // The sender chosen in the compose form (Job finder applications use the same one).
    sender: () => ({ fromEmail: $('#fromEmail').value, fromName: $('#fromName').value.trim() }),
    getConfig: () => cfg,
    current: () => ({
      to: chips.to.filter((c) => c.status === 'ok').map((c) => c.email),
      cc: chips.cc.filter((c) => c.status === 'ok').map((c) => c.email),
      bcc: chips.bcc.filter((c) => c.status === 'ok').map((c) => c.email),
      subject: subject.value.trim(),
      body: body.value,
      documentIds: composeDocs.get(),
    }),
    hasContent: () => chips.to.length + chips.cc.length + chips.bcc.length > 0 || !!subject.value.trim() || !!body.value.trim(),
    // how: 'replace' clears recipients first; 'add' merges (duplicates are skipped as usual)
    apply(t, how) {
      if (channel !== 'email') setChannel('email');
      if (how === 'replace') {
        chips.to = []; chips.cc = []; chips.bcc = [];
        ['to', 'cc', 'bcc'].forEach((f) => { renderChips(f); setMsg(f, ''); clearError(f); });
      }
      addEmails('to', t.to || []);
      addEmails('cc', t.cc || [], { announce: false });
      addEmails('bcc', t.bcc || [], { announce: false });
      if (t.subject && (how === 'replace' || !subject.value.trim())) { subject.value = t.subject; subject.dispatchEvent(new Event('input', { bubbles: true })); }
      if (t.body && (how === 'replace' || !body.value.trim())) { body.value = t.body; body.dispatchEvent(new Event('input', { bubbles: true })); }
      // Saved documents of the template: replace the selection, or add to it (max 3 are kept).
      const docIds = Array.isArray(t.documentIds) ? t.documentIds : [];
      if (how === 'replace') composeDocs.set(docIds);
      else if (docIds.length) composeDocs.set([...new Set([...composeDocs.get(), ...docIds])]);
      // Many recipients from a list: send one-by-one so nobody sees the others' addresses.
      if (chips.to.length > 5) separate.checked = true;
      updateSeparateLock(); updateSummary(); scheduleDraftSave();
      $('#f-to').scrollIntoView({ behavior: 'smooth', block: 'center' });
    },
  };

  // ================= Installable app (PWA / Android APK) =================
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => { /* app still works without it */ });
  }

  // ================= Boot =================
  async function boot() {
    try { cfg = { ...cfg, ...(await api('/api/config')) }; } catch (err) { toast(err.message, 'err', 8000); }
    $('#dropHint').textContent = `Max ${cfg.maxFiles} files · ${cfg.maxTotalMB} MB total`;
    $('#attachTip').dataset.tip = `Up to ${cfg.maxFiles} files, ${cfg.maxTotalMB} MB in total. .exe/.bat/.js files are blocked by email providers.`;
    window.UI.setPasswordRules(cfg.passwordRules);
    refreshRegisterRules();
    $('#authTabs').classList.toggle('hidden', !cfg.registrationOpen);
    switchAuthTab('login');
    const draft = readDraft();
    resetForm(false);
    applyDraft(draft);
    if (token) await enterApp();
    if (!me) { showLogin(); openInviteFromLink(); } else sessionStorage.removeItem(INVITE_KEY);
  }

  // ================= Invite links (?invite=CODE) =================
  // Opening someone's invite link shows the sign-up form with the code filled in and who sent it.
  const INVITE_KEY = 'es_invite';
  function inviteFromUrl() {
    const params = new URLSearchParams(location.search);
    const code = (params.get('invite') || '').trim().slice(0, 40);
    if (code) {
      sessionStorage.setItem(INVITE_KEY, code); // kept if the page is refreshed
      params.delete('invite');
      const rest = params.toString();
      history.replaceState(null, '', location.pathname + (rest ? `?${rest}` : '') + location.hash);
    }
    return code || sessionStorage.getItem(INVITE_KEY) || '';
  }
  async function openInviteFromLink() {
    const code = inviteFromUrl();
    if (!code) return;
    switchAuthTab('register');
    $('#rgInvite').value = code;
    const note = $('#rgInvitedBy');
    note.classList.remove('hidden', 'bad');
    note.textContent = 'Checking your invite…';
    try {
      const { inviter } = await api(`/api/invite/${encodeURIComponent(code)}`);
      note.innerHTML = `${icon('users')}<span><b>${esc(inviter)}</b> invited you. Create your account below.</span>`;
    } catch (err) {
      note.classList.add('bad');
      note.innerHTML = `${icon('alert')}<span>${esc(err.message)}</span>`;
    }
    setTimeout(() => $('#rgName').focus(), 60);
  }
  boot();
})();
