/* Account features: user menu, Email configuration, Change password and the Admin panel. */
(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const { esc, icon, openModal, closeModal, setFieldError, clearFieldErrors, showFormMessage, formatDate, debounce } = window.UI;
  const ES = () => window.ES;
  const jsonRequest = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  // ================= user menu =================
  const chip = $('#userChip');
  const dropdown = $('#userDropdown');
  function setMenuOpen(open) {
    dropdown.classList.toggle('hidden', !open);
    chip.setAttribute('aria-expanded', String(open));
  }
  chip.addEventListener('click', (event) => { event.stopPropagation(); setMenuOpen(dropdown.classList.contains('hidden')); });
  document.addEventListener('click', (event) => { if (!event.target.closest('#userMenu')) setMenuOpen(false); });
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') setMenuOpen(false); });

  const MENU_ACTIONS = {
    settings: () => openSettings(),
    password: () => openPassword(),
    invite: () => openInvite(),
    admin: () => openAdmin(),
    logout: () => ES().logout(),
  };
  dropdown.addEventListener('click', (event) => {
    const item = event.target.closest('[data-menu]');
    if (!item) return;
    setMenuOpen(false);
    MENU_ACTIONS[item.dataset.menu]();
  });
  $('#setupBannerBtn').addEventListener('click', () => openSettings());
  // Signed out: forget what was loaded for the previous account.
  document.addEventListener('es:logout', () => { settingsData = null; setMenuOpen(false); });

  // Runs whenever the signed-in account is (re)loaded.
  document.addEventListener('es:me', (event) => {
    const { user, emailConfigured } = event.detail;
    const isAdmin = user.role === 'superadmin';
    $('#userAvatar').textContent = (user.name || user.email || '?').trim().charAt(0).toUpperCase();
    $('#userName').textContent = user.name || user.email;
    $('#userRole').classList.toggle('hidden', !isAdmin);
    $('#menuName').textContent = user.name || '';
    $('#menuEmail').textContent = user.email || '';
    $('#menuAdmin').classList.toggle('hidden', !isAdmin);
    $('#setupBanner').classList.toggle('hidden', !!emailConfigured);
    // New accounts: open Email configuration once, automatically.
    if (!emailConfigured && localStorage.getItem('es_setup_prompted') !== user.id) {
      localStorage.setItem('es_setup_prompted', user.id);
      setTimeout(openSettings, 400);
    }
  });

  // ================= Email configuration =================
  const settingsModal = $('#settingsModal');
  const settingsForm = $('#settingsForm');
  const settingsMsg = $('#settingsMsg');
  // Provider choice fills host / port / security (in "Advanced") and relabels the two sign-in boxes.
  // Help texts are fixed strings from here, never user input.
  const PRESETS = {
    brevo: {
      host: 'smtp-relay.brevo.com', port: '2525', secure: 'auto', user: 'SMTP login', pass: 'SMTP key', userHint: 'xxxxxx@smtp-brevo.com',
      help: '<b>Brevo</b> (free, 300 emails a day): in Brevo open <b>SMTP &amp; API → SMTP</b>. Copy the <b>Login</b> and create an <b>SMTP key</b>. Add your From email under <b>Senders</b> and verify it first.',
    },
    gmail: {
      host: 'smtp.gmail.com', port: '465', secure: 'ssl', user: 'Gmail address', pass: 'App Password', userHint: 'you@gmail.com', sameFrom: true,
      help: '<b>Gmail</b>: turn on 2-Step Verification, then create an <b>App Password</b> at myaccount.google.com/apppasswords. Your normal password will not work.',
    },
    outlook: {
      host: 'smtp.office365.com', port: '587', secure: 'starttls', user: 'Email address', pass: 'Password', userHint: 'you@outlook.com', sameFrom: true,
      help: '<b>Outlook / Microsoft 365</b>: sign in with your full email address. Your admin may need to allow SMTP AUTH for your mailbox.',
    },
    zoho: {
      host: 'smtp.zoho.in', port: '465', secure: 'ssl', user: 'Email address', pass: 'Password', userHint: 'you@zohomail.in', sameFrom: true,
      help: '<b>Zoho Mail</b>: use an app-specific password if two-factor sign-in is on.',
    },
    other: {
      host: '', port: '2525', secure: 'auto', user: 'SMTP username', pass: 'SMTP password', userHint: 'Usually your email address',
      help: '<b>Other provider</b>: enter the SMTP host and port from your provider under <b>Advanced</b> below.',
    },
  };
  const FIELD_INPUTS = { host: 'cfgHost', port: 'cfgPort', user: 'cfgUser', pass: 'cfgPass', fromEmail: 'cfgFrom' };
  const ADVANCED_FIELDS = ['cfgHost', 'cfgPort', 'cfgSecure', 'cfgLimit'];
  let settingsData = null;
  let provider = '';

  const blockedPorts = () => (ES().getConfig().smtpBlockedPorts || []).map(String);
  const providerOfHost = (host) => Object.keys(PRESETS).find((key) => key !== 'other' && PRESETS[key].host === host) || (host ? 'other' : '');
  function updateAdvancedSummary() {
    const host = $('#cfgHost').value.trim();
    $('#cfgAdvSummary').textContent = host ? `· ${host} : ${$('#cfgPort').value}` : '';
  }
  // Shows the chosen provider; `fill` also writes its server settings into the Advanced boxes.
  function selectProvider(key, fill) {
    provider = key;
    const preset = PRESETS[key];
    $$('[data-preset]').forEach((button) => {
      const on = button.dataset.preset === key;
      button.classList.toggle('active', on);
      button.setAttribute('aria-checked', String(on));
    });
    const req = ' <span class="req">*</span>';
    $('#cfgUserLbl').innerHTML = (preset ? preset.user : 'Email / username') + req;
    $('#cfgPassLbl').innerHTML = (preset ? preset.pass : 'Password / SMTP key') + req;
    $('#cfgUser').placeholder = preset ? preset.userHint : 'you@example.com';
    $('#cfgHelp').innerHTML = preset ? preset.help : 'Pick a provider above – the server settings are filled in for you.';
    if (preset && fill) {
      // "Other" keeps a custom host, but clears a host that belongs to another provider card.
      const currentHost = $('#cfgHost').value.trim().toLowerCase();
      if (key !== 'other' || providerOfHost(currentHost) !== 'other') $('#cfgHost').value = preset.host;
      $('#cfgPort').value = preset.port;
      $('#cfgSecure').value = preset.secure;
      if (key === 'other') $('#cfgAdvanced').open = true;
    }
    updateAdvancedSummary();
  }
  // Ports the server cannot reach are greyed out, and so are providers that only work on them.
  function applyBlockedPorts() {
    const blocked = blockedPorts();
    $$('#cfgPort option').forEach((option) => {
      const off = blocked.includes(option.value);
      option.disabled = off;
      option.textContent = option.textContent.replace(/ – blocked here$/, '') + (off ? ' – blocked here' : '');
    });
    $$('[data-preset]').forEach((button) => {
      const preset = PRESETS[button.dataset.preset];
      const off = blocked.includes(preset.port) && button.dataset.preset !== 'other';
      button.classList.toggle('blocked', off);
      if (off) button.dataset.tip = `Not available here: this server cannot use port ${preset.port}.`; else delete button.dataset.tip;
    });
  }

  const selectedMode = () => ($('input[name=cfgMode]:checked') || {}).value || 'custom';
  function applyMode() {
    $('#customBox').classList.toggle('hidden', selectedMode() !== 'custom');
    $('#cfgTest').classList.toggle('hidden', selectedMode() !== 'custom');
    $('#cfgSendTest').classList.toggle('hidden', selectedMode() !== 'custom');
  }
  $$('input[name=cfgMode]').forEach((radio) => radio.addEventListener('change', () => { applyMode(); clearFieldErrors(settingsForm); }));

  function fillSettings(data) {
    settingsData = data;
    const smtp = data.smtp || {};
    $('#cfgHost').value = smtp.host || '';
    $('#cfgUser').value = smtp.user || '';
    $('#cfgPass').value = '';
    $('#cfgPass').placeholder = smtp.hasPassword ? '•••••• saved' : '';
    $('#cfgPort').value = String(smtp.port || 587);
    $('#cfgSecure').value = smtp.secure || 'auto';
    $('#cfgFrom').value = smtp.fromEmail || '';
    $('#cfgName').value = smtp.fromName || '';
    $('#cfgLimit').value = data.dailyLimit || 500;
    const defaultRadio = $('input[name=cfgMode][value=default]');
    defaultRadio.disabled = !data.canUseDefault;
    $('#modeDefaultRow').classList.toggle('disabled', !data.canUseDefault);
    $('#modeDefaultNote').textContent = data.canUseDefault
      ? (data.defaultFrom ? `(sends from ${data.defaultFrom})` : '')
      : '(Only the admin can allow this)';
    $(`input[name=cfgMode][value=${data.mode === 'default' && data.canUseDefault ? 'default' : 'custom'}]`).checked = true;
    applyMode();
    // A new account starts on the recommended provider; a saved one shows the provider it uses.
    const savedProvider = providerOfHost((smtp.host || '').toLowerCase());
    selectProvider(savedProvider || 'brevo', !smtp.host);
    $('#cfgAdvanced').open = savedProvider === 'other';
  }

  async function openSettings() {
    clearFieldErrors(settingsForm);
    showFormMessage(settingsMsg, '');
    const blocked = blockedPorts();
    const note = $('#cfgPortNote');
    note.classList.toggle('hidden', !blocked.length);
    note.textContent = blocked.length
      ? `This server cannot use ports ${blocked.join(', ')}, so Gmail, Outlook and Zoho will not work here. Use Brevo (free, 300 emails a day) or another provider that offers port 2525.`
      : '';
    applyBlockedPorts();
    openModal(settingsModal);
    $('#cfgSave').disabled = true; // nothing to save until the current settings are in
    try {
      fillSettings(await ES().api('/api/settings'));
      $('#cfgSave').disabled = false;
    } catch (err) {
      showFormMessage(settingsMsg, err.message);
    }
  }

  $$('[data-preset]').forEach((button) => button.addEventListener('click', () => {
    const key = button.dataset.preset;
    clearFieldErrors(settingsForm);
    selectProvider(key, true);
    // Gmail / Outlook / Zoho send from the account you sign in with.
    const user = $('#cfgUser').value.trim();
    if (PRESETS[key].sameFrom && ES().isValidEmail(user) && !$('#cfgFrom').value.trim()) $('#cfgFrom').value = user.toLowerCase();
    $('#cfgUser').focus();
  }));
  $('#cfgUser').addEventListener('change', () => {
    const user = $('#cfgUser').value.trim().toLowerCase();
    if (PRESETS[provider] && PRESETS[provider].sameFrom && ES().isValidEmail(user) && !$('#cfgFrom').value.trim()) $('#cfgFrom').value = user;
  });
  $('#cfgPort').addEventListener('change', () => {
    const port = $('#cfgPort').value;
    if (port === '465') $('#cfgSecure').value = 'ssl';
    else if (port === '587') $('#cfgSecure').value = 'starttls';
    updateAdvancedSummary();
  });
  $('#cfgHost').addEventListener('input', () => {
    const key = providerOfHost($('#cfgHost').value.trim().toLowerCase());
    if (key && key !== provider) selectProvider(key, false);
    updateAdvancedSummary();
  });

  // Reads and checks the form. Returns null (and marks fields) when something is missing.
  function readSmtpForm() {
    clearFieldErrors(settingsForm);
    const smtp = {
      host: $('#cfgHost').value.trim().toLowerCase(),
      port: Number($('#cfgPort').value),
      secure: $('#cfgSecure').value,
      user: $('#cfgUser').value.trim(),
      pass: $('#cfgPass').value,
      fromEmail: $('#cfgFrom').value.trim().toLowerCase(),
      fromName: $('#cfgName').value.trim(),
    };
    const hasSavedPassword = settingsData && settingsData.smtp && settingsData.smtp.hasPassword;
    const problems = [];
    if (!/^([a-z0-9-]+\.)+[a-z]{2,}$|^\d{1,3}(\.\d{1,3}){3}$/.test(smtp.host)) problems.push(['cfgHost', 'Enter a host name like smtp.gmail.com']);
    if (!smtp.user) problems.push(['cfgUser', 'SMTP username is required.']);
    if (!smtp.pass && !hasSavedPassword) problems.push(['cfgPass', 'SMTP password is required.']);
    if (!ES().isValidEmail(smtp.fromEmail)) problems.push(['cfgFrom', 'Enter a valid email address.']);
    if (/[<>"@\r\n]/.test(smtp.fromName)) problems.push(['cfgName', 'Name cannot contain < > " or @.']);
    const limit = Number($('#cfgLimit').value);
    if (!Number.isInteger(limit) || limit < 1 || limit > 2000) problems.push(['cfgLimit', 'Between 1 and 2000.']);
    problems.forEach(([field, message]) => setFieldError(field, message));
    revealAdvanced(problems.map(([field]) => field));
    return problems.length ? null : { smtp, dailyLimit: limit };
  }
  // A problem in a collapsed Advanced box opens it, so the marked field is visible.
  function revealAdvanced(fields) {
    if (fields.some((field) => ADVANCED_FIELDS.includes(field))) $('#cfgAdvanced').open = true;
  }
  // The server says which field an error is about; mark that box, otherwise show it under the form.
  function showSettingsError(err) {
    const inputId = err.data && FIELD_INPUTS[err.data.field];
    if (inputId) { showFormMessage(settingsMsg, ''); setFieldError(inputId, err.message); revealAdvanced([inputId]); } else showFormMessage(settingsMsg, err.message);
  }

  async function runSettingsAction(button, work) {
    showFormMessage(settingsMsg, '');
    button.disabled = true;
    try { await work(); } catch (err) { showSettingsError(err); } finally { button.disabled = false; }
  }
  async function testSettings(sendTest) {
    const form = readSmtpForm();
    if (!form) return;
    const result = await ES().api('/api/settings/test', jsonRequest('POST', { smtp: form.smtp, sendTest }));
    showFormMessage(settingsMsg, result.message || (sendTest ? 'Test email sent.' : 'Connection works.'), 'ok');
  }
  $('#cfgTest').addEventListener('click', () => runSettingsAction($('#cfgTest'), () => testSettings(false)));
  $('#cfgSendTest').addEventListener('click', () => runSettingsAction($('#cfgSendTest'), () => testSettings(true)));
  settingsForm.addEventListener('submit', (event) => {
    event.preventDefault();
    runSettingsAction($('#cfgSave'), async () => {
      const mode = selectedMode();
      let payload = { mode };
      if (mode === 'custom') {
        const form = readSmtpForm();
        if (!form) return;
        payload = { mode, ...form };
      }
      fillSettings(await ES().api('/api/settings', jsonRequest('PUT', payload)));
      ES().toast('Email configuration saved.');
      closeModal(settingsModal, true);
      ES().refreshMe().catch((err) => ES().toast(err.message, 'err')); // the popup is closed: report by toast
    });
  });

  // ================= Invite friends (every user has their own link) =================
  const inviteModal = $('#inviteModal');
  let inviteLink = '';
  const inviteMessage = () => {
    const me = ES().getMe();
    const from = me && me.user ? me.user.name : 'A friend';
    return `${from} invited you to Email Scheduler – schedule emails and WhatsApp messages with attachments.\n\n`
      + `Create your account here (the invite is already filled in):\n${inviteLink}`;
  };
  async function copyText(text, done) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = Object.assign(document.createElement('textarea'), { value: text }); // older phones
      document.body.appendChild(area); area.select();
      const copied = document.execCommand('copy');
      area.remove();
      if (!copied) { ES().toast('Copy did not work – select the text and copy it yourself.', 'warn'); return; }
    }
    ES().toast(done);
  }
  async function openInvite() {
    openModal(inviteModal);
    showFormMessage($('#inviteMsg'), '');
    $('#inviteShare').classList.toggle('hidden', !navigator.share);
    try {
      const data = await ES().api('/api/invite');
      inviteLink = `${location.origin}${location.pathname.replace(/[^/]*$/, '')}?invite=${encodeURIComponent(data.code)}`;
      $('#inviteLink').value = inviteLink;
      $('#inviteCount').textContent = data.people.length;
      $('#invitePeople').innerHTML = data.people.length
        ? data.people.map((person) => `<li><span class="avatar sm">${esc((person.name || '?').charAt(0).toUpperCase())}</span><b>${esc(person.name)}</b>`
          + `<span class="muted small">joined ${esc(formatDate(person.createdAt))}${person.active ? '' : ' · inactive'}</span></li>`).join('')
        : '<li class="muted small">Nobody has joined with your link yet.</li>';
    } catch (err) {
      $('#inviteLink').value = '';
      showFormMessage($('#inviteMsg'), err.message);
    }
  }
  $('#inviteCopy').addEventListener('click', () => inviteLink && copyText(inviteLink, 'Invite link copied.'));
  $('#inviteCopyMsg').addEventListener('click', () => inviteLink && copyText(inviteMessage(), 'Invite message copied.'));
  $('#inviteWhatsApp').addEventListener('click', () => {
    if (inviteLink) window.open(`https://wa.me/?text=${encodeURIComponent(inviteMessage())}`, '_blank', 'noopener');
  });
  $('#inviteShare').addEventListener('click', () => {
    if (inviteLink) navigator.share({ title: 'Email Scheduler invite', text: inviteMessage() }).catch(() => { /* closed */ });
  });
  $('#inviteLink').addEventListener('focus', (event) => event.target.select());

  // ================= Change password =================
  const passwordModal = $('#passwordModal');
  const passwordForm = $('#passwordForm');
  const passwordMsg = $('#passwordMsg');
  const refreshPasswordRules = window.UI.mountPasswordChecklist($('#pwRules'), $('#pwNew'));

  function openPassword() {
    const me = ES().getMe();
    passwordForm.reset();
    clearFieldErrors(passwordForm);
    showFormMessage(passwordMsg, '');
    $('#pwUser').value = me && me.user ? me.user.email : '';
    refreshPasswordRules();
    openModal(passwordModal);
  }
  passwordForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearFieldErrors(passwordForm);
    showFormMessage(passwordMsg, '');
    const currentPassword = $('#pwCurrent').value;
    const newPassword = $('#pwNew').value;
    const problems = [];
    if (!currentPassword) problems.push(['pwCurrent', 'Enter your current password.']);
    if (window.UI.unmetRules(newPassword).length) problems.push(['pwNew', 'Meet all the rules below.']);
    else if (newPassword === currentPassword) problems.push(['pwNew', 'Choose a password different from the current one.']);
    if (newPassword !== $('#pwConfirm').value) problems.push(['pwConfirm', 'Passwords do not match.']);
    if (problems.length) { problems.forEach(([field, message]) => setFieldError(field, message)); return; }
    const button = $('#pwSave');
    button.disabled = true;
    try {
      const result = await ES().api('/api/account/password', jsonRequest('POST', { currentPassword, newPassword }));
      if (result.token) ES().setToken(result.token);
      closeModal(passwordModal, true);
      passwordForm.reset();
      ES().toast('Password changed. Other devices will need to sign in again.');
    } catch (err) {
      if (/current/i.test(err.message)) setFieldError('pwCurrent', err.message);
      else showFormMessage(passwordMsg, err.message);
    } finally {
      button.disabled = false;
    }
  });

  // ================= Admin panel (super admin only) =================
  const adminModal = $('#adminModal');
  const adminState = { search: '', status: 'all', page: 1, pages: 1, pageSize: 20 };
  let adminRequest = 0;

  function openAdmin() {
    const me = ES().getMe();
    if (!me || me.user.role !== 'superadmin') return;
    openModal(adminModal);
    loadUsers();
  }

  async function loadUsers() {
    const requestId = ++adminRequest; // ignore answers to older searches
    const query = new URLSearchParams({ search: adminState.search, status: adminState.status, page: String(adminState.page), pageSize: String(adminState.pageSize) });
    $('#adminBody').innerHTML = `<tr><td colspan="10" class="empty">Loading…</td></tr>`;
    try {
      const data = await ES().api(`/api/admin/users?${query}`);
      if (requestId !== adminRequest) return;
      Object.assign(adminState, { page: data.page, pages: data.pages });
      renderUsers(data);
    } catch (err) {
      if (requestId === adminRequest) $('#adminBody').innerHTML = `<tr><td colspan="10" class="empty">${esc(err.message)}</td></tr>`;
    }
  }

  // Date on one line, time below it.
  const dateCell = (iso) => {
    if (!iso) return '<span class="muted">–</span>';
    const d = new Date(iso);
    const day = d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
    const time = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
    return `<div class="dt"><span>${esc(day)}</span><span class="muted small">${esc(time)}</span></div>`;
  };
  const toggleCell = (user, field, label) =>
    `<label class="switch-row mini" data-tip="${esc(label)}"><input type="checkbox" data-toggle="${field}" data-id="${esc(user.id)}" ${user[field] ? 'checked' : ''} /><span class="switch"></span></label>`;

  function renderUsers(data) {
    $('#adminTotal').textContent = `(${data.total})`;
    $('#adminInfo').textContent = data.total ? `${data.total} user${data.total === 1 ? '' : 's'}` : '';
    $('#adminPage').textContent = `Page ${data.page} of ${data.pages}`;
    $('#adminPrev').disabled = data.page <= 1;
    $('#adminNext').disabled = data.page >= data.pages;
    if (!data.items.length) {
      $('#adminBody').innerHTML = `<tr><td colspan="10" class="empty">${adminState.search || adminState.status !== 'all' ? 'No users match.' : 'No users have registered yet.'}</td></tr>`;
      return;
    }
    $('#adminBody').innerHTML = data.items.map((user) => `
      <tr class="${user.active ? '' : 'inactive'}">
        <td data-label="User">
          <div class="u-cell"><span class="avatar sm">${esc((user.name || '?').trim().charAt(0).toUpperCase())}</span>
            <div class="u-text"><b>${esc(user.name)}</b><span class="u-mail" data-tip="${esc(user.email)}">${esc(user.email)}</span></div></div>
        </td>
        <td data-label="Invited by">${user.invitedByName ? esc(user.invitedByName) : '<span class="muted">–</span>'}</td>
        <td data-label="Joined">${dateCell(user.createdAt)}</td>
        <td data-label="Last login">${dateCell(user.lastLoginAt)}</td>
        <td data-label="Email">${user.emailConfigured ? '<span class="tag ok">Set up</span>' : '<span class="tag no">Not set up</span>'}</td>
        <td data-label="Active jobs" class="num">${Number(user.activeJobs) || 0}</td>
        <td data-label="Sent today" class="num">${Number(user.sentToday) || 0}</td>
        <td data-label="Status"><div class="status-cell">${toggleCell(user, 'active', 'Inactive users cannot sign in and their messages wait')}<span class="tag ${user.active ? 'ok' : 'off'}">${user.active ? 'Active' : 'Inactive'}</span></div></td>
        <td data-label="Shared email">${toggleCell(user, 'allowDefault', 'Allow this user to send through the shared default email account')}</td>
        <td data-label="Action" class="right">${user.active
    ? '<span class="muted small" data-tip="Deactivate the user first to delete">–</span>'
    : `<button type="button" class="act danger" data-delete="${esc(user.id)}" data-name="${esc(user.name)}">${icon('trash')}Delete</button>`}</td>
      </tr>`).join('');
  }

  $('#adminBody').addEventListener('change', async (event) => {
    const box = event.target.closest('[data-toggle]');
    if (!box) return;
    const field = box.dataset.toggle;
    box.disabled = true;
    try {
      await ES().api(`/api/admin/users/${encodeURIComponent(box.dataset.id)}`, jsonRequest('PATCH', { [field]: box.checked }));
      ES().toast(field === 'active' ? (box.checked ? 'User activated.' : 'User deactivated.') : (box.checked ? 'Shared email allowed.' : 'Shared email turned off.'));
      if (field === 'active') loadUsers(); // status label and Delete button depend on it
    } catch (err) {
      box.checked = !box.checked;
      ES().toast(err.message, 'err');
    } finally {
      box.disabled = false;
    }
  });
  $('#adminBody').addEventListener('click', async (event) => {
    const button = event.target.closest('[data-delete]');
    if (!button) return;
    if (!confirm(`Delete "${button.dataset.name}"? Their scheduled messages, templates and settings are removed. This can't be undone.`)) return;
    button.disabled = true;
    try {
      await ES().api(`/api/admin/users/${encodeURIComponent(button.dataset.delete)}`, { method: 'DELETE' });
      ES().toast('User deleted.');
      loadUsers();
    } catch (err) {
      button.disabled = false;
      ES().toast(err.message, 'err');
    }
  });
  const searchUsers = debounce(() => { adminState.search = $('#adminSearch').value.trim(); adminState.page = 1; loadUsers(); }, 300);
  $('#adminSearch').addEventListener('input', searchUsers);
  $('#adminStatus').addEventListener('change', () => { adminState.status = $('#adminStatus').value; adminState.page = 1; loadUsers(); });
  $('#adminPrev').addEventListener('click', () => { if (adminState.page > 1) { adminState.page--; loadUsers(); } });
  $('#adminNext').addEventListener('click', () => { if (adminState.page < adminState.pages) { adminState.page++; loadUsers(); } });
})();
