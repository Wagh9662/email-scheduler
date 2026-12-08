// "New version available" prompt. Works in the browser, the installed app and the Android app,
// because all of them load this page. The page knows its own version (<meta name="app-version">);
// version.json on the server says which version is live. When they differ, the user is offered a reload.
(() => {
  const CHECK_EVERY_MS = 5 * 60 * 1000;
  const running = (document.querySelector('meta[name="app-version"]') || {}).content || '';
  let shownFor = '';
  let dismissedFor = sessionStorage.getItem('es_update_later') || '';

  async function liveVersion() {
    try {
      const res = await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return '';
      const data = await res.json();
      return String(data.version || '');
    } catch {
      return ''; // offline: try again later
    }
  }

  // Drops cached copies of the old files, then loads the new release.
  async function applyUpdate(button) {
    button.disabled = true;
    button.textContent = 'Updating…';
    try {
      const regs = navigator.serviceWorker ? await navigator.serviceWorker.getRegistrations() : [];
      await Promise.all(regs.map((reg) => reg.update().catch(() => {})));
      if (window.caches) await Promise.all((await caches.keys()).map((key) => caches.delete(key)));
    } finally {
      location.reload();
    }
  }

  function showPrompt(version) {
    if (shownFor === version || dismissedFor === version) return;
    shownFor = version;
    const box = document.createElement('div');
    box.className = 'update-prompt';
    box.setAttribute('role', 'alertdialog');
    box.setAttribute('aria-labelledby', 'updateTitle');
    box.innerHTML = `
      <div class="update-icon" aria-hidden="true"><svg class="i"><use href="#i-refresh"/></svg></div>
      <div class="update-text">
        <b id="updateTitle">New version available</b>
        <span>Update now to get the latest fixes and features. Your drafts are kept.</span>
      </div>
      <div class="update-actions">
        <button type="button" class="btn ghost sm" data-later>Later</button>
        <button type="button" class="btn primary sm" data-update>Update now</button>
      </div>`;
    box.querySelector('[data-update]').addEventListener('click', (event) => applyUpdate(event.currentTarget));
    box.querySelector('[data-later]').addEventListener('click', () => {
      dismissedFor = version;
      sessionStorage.setItem('es_update_later', version); // ask again next time the app is opened
      box.remove();
    });
    document.body.appendChild(box);
    requestAnimationFrame(() => box.classList.add('show'));
  }

  // Only phones and the installed/Android app get the prompt. On a computer the browser simply loads
  // the new version the next time the page is opened or refreshed (pages are never cached for long).
  const onMobile = () => window.matchMedia('(display-mode: standalone)').matches
    || window.navigator.standalone === true // iPhone home-screen app
    || document.referrer.startsWith('android-app://') // the Android app (TWA)
    || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);

  async function check() {
    if (!running || !onMobile()) return;
    const live = await liveVersion();
    if (live && live !== running) showPrompt(live);
  }

  window.addEventListener('load', () => setTimeout(check, 3000));
  setInterval(() => { if (!document.hidden) check(); }, CHECK_EVERY_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  window.addEventListener('online', check);
})();
