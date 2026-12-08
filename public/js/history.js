/* Sent history: one row per recipient, kept in this browser too, so the record
   survives even if the free server restarts and forgets its list. */
(() => {
  const $ = (s) => document.querySelector(s);
  const KEY = 'es_history_v1';
  const MAX_ROWS = 20000;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (d) => new Date(d).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

  function load() {
    try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; }
  }
  function save(h) {
    const keys = Object.keys(h);
    if (keys.length > MAX_ROWS) { // keep the newest rows
      keys.sort((a, b) => Date.parse(h[a].at) - Date.parse(h[b].at)).slice(0, keys.length - MAX_ROWS).forEach((k) => delete h[k]);
    }
    try { localStorage.setItem(KEY, JSON.stringify(h)); } catch { /* storage full: keep in memory */ }
  }
  let history = load();
  // Signed out: drop the rows from memory; they are read again (for whoever signs in) on next use.
  document.addEventListener('es:logout', () => { history = null; });
  const getHistory = () => (history || (history = load()));

  // Turn a job into per-recipient rows.
  function rowsFor(j) {
    const done = ['sent', 'failed', 'cancelled'].includes(j.status) || (j.done || 0) > 0;
    if (!done) return [];
    const at = j.sentAt || j.cancelledAt || j.sendAt;
    const channel = j.channel === 'whatsapp' ? 'WhatsApp' : 'Email';
    const subject = j.subject || '';
    const fmtTo = (x) => (j.channel === 'whatsapp' ? '+' + x : x);
    const failed = new Map((j.failedList || []).map((f) => [f.email.replace(/^\+/, ''), f.error]));
    const rows = [];
    const oneByOne = j.separate || j.channel === 'whatsapp';
    j.to.forEach((r, i) => {
      let status;
      let error = '';
      if (oneByOne) {
        if (failed.has(r)) { status = 'failed'; error = failed.get(r); }
        else if (i < (j.done || 0) || (j.status === 'sent' && !j.done)) status = 'sent';
        else if (j.status === 'cancelled') status = 'cancelled';
        else return; // not reached yet
      } else {
        status = j.status;
        error = j.status === 'failed' ? (j.error || '') : '';
      }
      rows.push({ key: `${j.id}|to|${r}`, at, channel, type: 'To', to: fmtTo(r), subject, status, error, attachments: (j.attachments || []).map((a) => a.name).join('; ') });
    });
    const copies = oneByOne ? (j.done > 0 || j.status === 'sent') : true;
    if (copies && j.status !== 'cancelled') {
      for (const [type, list] of [['CC', j.cc || []], ['BCC', j.bcc || []]]) {
        list.forEach((r) => rows.push({ key: `${j.id}|${type}|${r}`, at, channel, type, to: r, subject, status: j.status === 'failed' && !oneByOne ? 'failed' : 'sent', error: '', attachments: '' }));
      }
    }
    return rows;
  }

  document.addEventListener('jobs:loaded', (e) => {
    getHistory();
    let changed = false;
    for (const j of e.detail || []) {
      for (const row of rowsFor(j)) {
        const old = history[row.key];
        if (!old || old.status !== row.status || old.at !== row.at) { history[row.key] = row; changed = true; }
      }
    }
    if (changed) save(history);
    if (!$('#histModal').classList.contains('hidden')) render();
  });

  // ---------- UI ----------
  function filtered() {
    const q = $('#histSearch').value.trim().toLowerCase();
    const ch = $('#histChannel').value;
    const st = $('#histStatus').value;
    return Object.values(getHistory())
      .filter((r) => (!ch || r.channel === ch) && (!st || r.status === st) &&
        (!q || (r.to + ' ' + r.subject).toLowerCase().includes(q)))
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  }
  function render() {
    const all = Object.values(getHistory());
    const list = filtered();
    const count = (s) => all.filter((r) => r.status === s).length;
    $('#histStats').innerHTML =
      `<span class="badge sent">${count('sent')} sent</span> <span class="badge failed">${count('failed')} failed</span>` +
      (count('cancelled') ? ` <span class="badge cancelled">${count('cancelled')} cancelled</span>` : '') +
      ` <span class="muted small">· ${new Set(all.filter((r) => r.status === 'sent').map((r) => r.to)).size} unique recipients</span>`;
    const shown = list.slice(0, 500);
    $('#histBody').innerHTML = shown.length ? shown.map((r) => `
      <tr>
        <td class="nowrap h-date">${esc(fmt(r.at))}</td>
        <td class="h-chan">${r.channel === 'WhatsApp' ? '<span class="chan whatsapp"><svg class="i"><use href="#i-wa"/></svg></span>' : '<span class="chan email"><svg class="i"><use href="#i-mail"/></svg></span>'}</td>
        <td class="break h-to">${esc(r.to)}${r.type !== 'To' ? ` <span class="muted small">(${esc(r.type)})</span>` : ''}</td>
        <td class="break h-subj">${esc(r.subject)}</td>
        <td class="h-status"><span class="badge ${esc(r.status)}" ${r.error ? `data-tip="${esc(r.error)}"` : ''}>${esc(r.status)}</span></td>
      </tr>`).join('') : `<tr class="empty-row"><td colspan="5" class="empty">${window.UI.icon('clock')}No records${$('#histSearch').value ? ' match your search' : ' yet'}.</td></tr>`;
    $('#histMore').textContent = list.length > 500 ? `Showing the latest 500 of ${list.length}. Download CSV for all.` : `${list.length} record${list.length === 1 ? '' : 's'}`;
  }

  function csv() {
    const rows = filtered();
    // Cells starting with = + - @ would run as formulas in Excel: prefix them with a quote.
    const cell = (v) => { const text = String(v ?? ''); return `"${(/^[=+@-]/.test(text) ? "'" + text : text).replace(/"/g, '""')}"`; };
    const lines = [['Date', 'Channel', 'Type', 'Recipient', 'Subject', 'Status', 'Error', 'Attachments'].map(cell).join(',')]
      .concat(rows.map((r) => [new Date(r.at).toLocaleString(), r.channel, r.type, r.to, r.subject, r.status, r.error, r.attachments].map(cell).join(',')));
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `sent-history-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  const modal = $('#histModal');
  $('#historyBtn').addEventListener('click', () => { render(); window.UI.openModal(modal); });
  $('#histClose').setAttribute('data-close', '');
  const renderSoon = window.UI.debounce(render, 200);
  $('#histSearch').addEventListener('input', renderSoon);
  ['histChannel', 'histStatus'].forEach((id) => $('#' + id).addEventListener('change', render));
  $('#histCsv').addEventListener('click', csv);
  $('#histClear').addEventListener('click', () => {
    if (!confirm('Delete the saved history in this browser? (Download the CSV first if you want to keep it.)')) return;
    history = {};
    save(history);
    render();
  });

  window.SentHistory = { rowsFor };
})();
