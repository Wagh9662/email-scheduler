/* Forgot password: "Forgot password?" on the login form asks for a reset link by email; opening that link
   (?reset=TOKEN) shows "Set a new password" and signs the user in. Loaded after app.js (uses window.ES / window.UI). */
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const ES = window.ES;
  const UI = window.UI;
  const loginView = $('#loginView');
  if (!ES || !UI || !loginView || !$('#forgotForm')) return;

  // Small link-style button; styles.css belongs to the UI team, so it lives here.
  const style = document.createElement('style');
  style.textContent = '.auth-link{display:block;margin:12px auto 0;background:none;border:0;padding:4px 6px;'
    + 'color:var(--primary);font:inherit;font-size:13px;cursor:pointer}.auth-link:hover{text-decoration:underline}';
  document.head.appendChild(style);

  const SUBTITLES = {
    forgot: 'Forgot your password? We will email you a link to choose a new one.',
    reset: 'Choose a new password for your account.',
  };
  const AUTH_FORMS = ['#loginForm', '#registerForm', '#forgotForm', '#resetForm'];
  let mode = null; // null (app.js handles login / register), 'forgot' or 'reset'

  // ---------- ?reset=TOKEN: read once, then removed from the address bar so it is not kept in history ----------
  const params = new URLSearchParams(location.search);
  const resetToken = (params.get('reset') || '').trim();
  if (params.has('reset')) {
    params.delete('reset');
    const rest = params.toString();
    history.replaceState(null, '', location.pathname + (rest ? `?${rest}` : '') + location.hash);
  }
  if (resetToken) { // a damaged link still opens the form; the server explains that it is invalid
    // A reset link is for the account it was sent to: drop any other sign-in on this device before app.js uses it.
    ES.setToken('');
    mode = 'reset';
  }

  function showMode(next) {
    mode = next;
    if (!mode) return;
    AUTH_FORMS.forEach((selector) => $(selector).classList.toggle('hidden', selector !== `#${mode}Form`));
    $$('[data-auth-tab]').forEach((button) => button.classList.remove('active'));
    $('#authSubtitle').textContent = SUBTITLES[mode];
    UI.showFormMessage($(`#${mode}Msg`), '');
    if (mode === 'reset') refreshResetRules(); // rule labels arrive from /api/config after start-up
    setTimeout(() => $(mode === 'forgot' ? '#fgEmail' : '#rsPass').focus(), 50);
  }
  function backToLogin() {
    mode = null;
    $$('[data-auth-tab="login"]').forEach((button) => button.click()); // app.js restores the login form and subtitle
  }

  // app.js shows the login form whenever the login screen opens (start-up, log out); put our form back on top.
  new MutationObserver(() => { if (mode && !loginView.classList.contains('hidden')) showMode(mode); })
    .observe(loginView, { attributes: true, attributeFilter: ['class'] });
  // The Log in / Create account tabs always leave the forgot / reset forms.
  $$('[data-auth-tab]').forEach((button) => button.addEventListener('click', () => {
    mode = null;
    $('#forgotForm').classList.add('hidden');
    $('#resetForm').classList.add('hidden');
  }));

  $('#forgotLink').addEventListener('click', () => {
    $('#fgEmail').value = $('#lgUser').value.includes('@') ? $('#lgUser').value.trim() : '';
    showMode('forgot');
  });
  $$('[data-back-to-login]').forEach((button) => button.addEventListener('click', backToLogin));

  const post = (path, payload) => ES.api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });

  $('#forgotForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const messageEl = $('#forgotMsg');
    const email = $('#fgEmail').value.trim().toLowerCase();
    if (!ES.isValidEmail(email)) { UI.showFormMessage(messageEl, 'Enter a valid email address.'); return; }
    const button = $('#forgotBtn');
    button.disabled = true;
    try {
      const data = await post('/api/password/forgot', { email });
      UI.showFormMessage(messageEl, data.message, 'ok');
    } catch (err) {
      UI.showFormMessage(messageEl, err.message);
    } finally {
      button.disabled = false;
    }
  });

  const refreshResetRules = UI.mountPasswordChecklist($('#rsRules'), $('#rsPass'));

  $('#resetForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const messageEl = $('#resetMsg');
    const newPassword = $('#rsPass').value;
    const problem = UI.unmetRules(newPassword).length ? 'Your password does not meet all the rules below it.'
      : newPassword !== $('#rsPass2').value ? 'The two passwords do not match.' : '';
    if (problem) { UI.showFormMessage(messageEl, problem); return; }
    const button = $('#rsBtn');
    button.disabled = true;
    try {
      const data = await post('/api/password/reset', { token: resetToken, newPassword });
      ES.setToken(data.token);
      UI.showFormMessage(messageEl, 'Password changed. Signing you in…', 'ok');
      location.reload();
    } catch (err) {
      UI.showFormMessage(messageEl, err.message);
      button.disabled = false;
    }
  });

  if (mode === 'reset' && !loginView.classList.contains('hidden')) showMode('reset');
})();
