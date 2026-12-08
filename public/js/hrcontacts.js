/* HR contacts (Job finder → HR contacts): which address to apply to per company. Search, add, delete.
   Also the shared source labels used by the job cards and the Apply-by-email popup. */
(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const { esc, icon, setFieldError, clearFieldErrors, showFormMessage, formatDate, debounce } = window.UI;
  const ES = () => window.ES;
  const jsonRequest = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  // Where an HR address came from: badge text, tag class and the hint shown under the To box.
  const SOURCES = {
    post: { badge: 'Job alert', cls: 'money', hint: 'found in the job alert' },
    alert: { badge: 'Job alert', cls: 'money', hint: 'found in the job alert' },
    gmail: { badge: 'Gmail', cls: 'portal', hint: 'from your Gmail' },
    sent: { badge: 'Emailed before', cls: 'ok', hint: 'you emailed them before' },
    manual: { badge: 'Saved by you', cls: 'off', hint: 'saved contact' },
  };
  const sourceOf = (source) => SOURCES[source] || null;

  // Saves a contact typed by the user. Throws an Error with .data = { field, error }.
  const save = (company, email) => ES().api('/api/hr-contacts', jsonRequest('POST', { company, email }));

  // ---------- the HR contacts tab ----------
  const form = $('#hrAddForm');
  const state = { search: '', page: 1, pages: 1 };
  let listRequest = 0;
  let loaded = false;

  async function load() {
    const id = ++listRequest;
    const query = new URLSearchParams({ search: state.search, page: String(state.page), pageSize: '20' });
    if (!loaded) $('#hrList').innerHTML = '<li class="empty">Loading…</li>';
    try {
      const data = await ES().api(`/api/hr-contacts?${query}`);
      if (id !== listRequest) return;
      loaded = true;
      state.pages = data.pages;
      state.page = data.page;
      render(data);
    } catch (err) {
      if (id === listRequest) $('#hrList').innerHTML = `<li class="empty">${icon('alert')}${esc(err.message)}</li>`;
    }
  }

  function render(data) {
    $('#hrInfo').textContent = `${data.total} contact${data.total === 1 ? '' : 's'}`;
    $('#hrPage').textContent = `Page ${data.page} of ${data.pages}`;
    $('#hrPrev').disabled = data.page <= 1;
    $('#hrNext').disabled = data.page >= data.pages;
    if (!data.items.length) {
      $('#hrList').innerHTML = `<li class="empty">${icon('users')}${state.search ? 'No contact matches this search.' : 'No HR contacts yet. They are saved when you apply by email, found in job alerts, or added here.'}</li>`;
      return;
    }
    $('#hrList').innerHTML = data.items.map((contact) => {
      const source = sourceOf(contact.source) || { badge: contact.source, cls: 'off' };
      return `
      <li class="hr-item">
        <div class="hr-main">
          <div class="hr-company">${esc(contact.company)}</div>
          <a class="hr-email" href="mailto:${esc(contact.email)}">${esc(contact.email)}</a>
        </div>
        <span class="tag ${esc(source.cls)}">${esc(source.badge)}</span>
        <span class="muted small hr-date">${esc(formatDate(contact.updatedAt))}</span>
        <button type="button" class="icon-btn xs" data-hr-del="${esc(contact.id)}" data-company="${esc(contact.company)}" aria-label="Delete ${esc(contact.email)} for ${esc(contact.company)}" data-tip="Delete" data-tip-pos="left">${icon('trash')}</button>
      </li>`;
    }).join('');
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearFieldErrors(form);
    showFormMessage($('#hrMsg'), '');
    const company = $('#hrCompany').value.trim();
    const email = $('#hrEmail').value.trim();
    if (!company) setFieldError('hrCompany', 'Enter the company name.');
    if (!email) setFieldError('hrEmail', 'Enter the HR email address.');
    if (!company || !email) { $(company ? '#hrEmail' : '#hrCompany').focus(); return; }
    const button = $('#hrAdd');
    button.disabled = true;
    try {
      const saved = await save(company, email);
      ES().toast(saved && saved.existed ? `${email} was already saved for ${company}.` : `Saved ${email} for ${company}.`, saved && saved.existed ? 'warn' : 'ok');
      $('#hrCompany').value = '';
      $('#hrEmail').value = '';
      state.page = 1;
      load();
      document.dispatchEvent(new CustomEvent('hr:changed'));
    } catch (err) {
      const field = err.data && err.data.field;
      if (field === 'company' || field === 'email') setFieldError(field === 'company' ? 'hrCompany' : 'hrEmail', err.message);
      else showFormMessage($('#hrMsg'), err.message);
    } finally {
      button.disabled = false;
    }
  });

  $('#hrList').addEventListener('click', async (event) => {
    const button = event.target.closest('[data-hr-del]');
    if (!button || !confirm(`Delete this HR contact for ${button.dataset.company}?`)) return;
    button.disabled = true;
    try {
      await ES().api(`/api/hr-contacts/${encodeURIComponent(button.dataset.hrDel)}`, { method: 'DELETE' });
      ES().toast('Contact deleted.');
      load();
      document.dispatchEvent(new CustomEvent('hr:changed'));
    } catch (err) {
      button.disabled = false;
      ES().toast(err.message, 'err');
    }
  });
  $('#hrSearch').addEventListener('input', debounce((event) => { state.search = event.target.value.trim(); state.page = 1; load(); }, 300));
  $('#hrPrev').addEventListener('click', () => { if (state.page > 1) { state.page -= 1; load(); } });
  $('#hrNext').addEventListener('click', () => { if (state.page < state.pages) { state.page += 1; load(); } });

  // Job finder switched to this tab: refresh the list.
  document.addEventListener('jf:tab', (event) => { if (event.detail === 'hr') load(); });
  document.addEventListener('es:logout', () => {
    listRequest += 1;
    loaded = false;
    state.search = ''; state.page = 1;
    $('#hrSearch').value = '';
    $('#hrList').innerHTML = '';
  });

  window.HrContacts = { sourceOf, save };
})();
