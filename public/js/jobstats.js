/* Job finder → Stats: totals, jobs found vs applied per day, results by portal and the keywords
   of the jobs applied to. Plain SVG/CSS charts (no chart library); every chart has a table view. */
(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const { esc, icon, debounce } = window.UI;
  const ES = () => window.ES;

  const pane = $('#jfStatsPane');
  const body = $('#stBody');
  const SERIES = [
    { key: 'found', label: 'Found', cls: 'found' },
    { key: 'applied', label: 'Applied', cls: 'applied' },
  ];
  let days = 30;
  let data = null;
  let loadRequest = 0;
  let activeDay = -1;

  const num = (value) => Number(value) || 0;
  const fmtNum = (value) => num(value).toLocaleString();
  const percent = (part, whole) => (whole ? Math.round((num(part) / num(whole)) * 100) : 0);
  // "2026-12-08" -> local date (not UTC midnight, which can show the day before)
  const dayOf = (key) => { const [y, m, d] = String(key).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1); };
  const dayLabel = (key) => dayOf(key).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  const dayLong = (key) => dayOf(key).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });

  // ---------- load ----------
  async function load() {
    const id = ++loadRequest;
    $$('[data-st-days]', pane).forEach((b) => { b.disabled = true; });
    if (!data) body.innerHTML = '<div class="empty">Loading…</div>';
    else body.classList.add('loading');
    try {
      const result = await ES().api(`/api/jobfinder/stats?days=${days}`);
      if (id !== loadRequest) return;
      data = result;
      activeDay = -1;
      render();
    } catch (err) {
      if (id === loadRequest) body.innerHTML = `<div class="empty">${icon('alert')}${esc(err.message)}</div>`;
    } finally {
      if (id === loadRequest) {
        body.classList.remove('loading');
        $$('[data-st-days]', pane).forEach((b) => { b.disabled = false; });
      }
    }
  }
  $$('[data-st-days]', pane).forEach((button) => button.addEventListener('click', () => {
    days = Number(button.dataset.stDays);
    $$('[data-st-days]', pane).forEach((b) => { b.classList.toggle('active', b === button); b.setAttribute('aria-pressed', String(b === button)); });
    load();
  }));

  // ---------- render ----------
  function totals() {
    const perDay = data.perDay || [];
    const found = Number.isFinite(data.found) ? data.found : perDay.reduce((sum, day) => sum + num(day.found), 0);
    const applied = num(data.applied);
    const replied = num(data.replied);
    // Same formula as the portal table (replied / applied); the server's replyRate (0–1 or 0–100) only as a fallback.
    const serverRate = Number(data.replyRate);
    const rate = applied ? percent(replied, applied) : Number.isFinite(serverRate) ? Math.round(serverRate <= 1 ? serverRate * 100 : serverRate) : 0;
    return { found, applied, replied, rate, interviews: num(data.interviews), offers: num(data.offers) };
  }

  function render() {
    const t = totals();
    const tiles = [
      ['Found', fmtNum(t.found), 'briefcase'],
      ['Applied', fmtNum(t.applied), 'send'],
      ['Replied', fmtNum(t.replied), 'inbox'],
      ['Reply rate', `${t.rate}%`, 'zap'],
      ['Interviews', fmtNum(t.interviews), 'calendar'],
      ['Offers', fmtNum(t.offers), 'star'],
    ];
    body.innerHTML = `
      <div class="st-kpis" role="list" aria-label="Totals for the last ${days} days">
        ${tiles.map(([label, value, name]) => `<div class="st-kpi" role="listitem">${icon(name)}<span class="st-kpi-label">${esc(label)}</span><b>${esc(value)}</b></div>`).join('')}
      </div>
      <section class="st-card" aria-labelledby="stDayTitle">
        <div class="st-card-head">
          <h3 id="stDayTitle">Jobs found vs applied per day</h3>
          <div class="st-legend" aria-hidden="true">${SERIES.map((s) => `<span><i class="sw ${s.cls}"></i>${esc(s.label)}</span>`).join('')}</div>
        </div>
        <div class="st-chart" id="stChart"></div>
        <details class="st-table"><summary>Show as table</summary>${dayTable()}</details>
      </section>
      <div class="st-grid">
        <section class="st-card" aria-labelledby="stPortalTitle"><h3 id="stPortalTitle">By portal</h3>${portalTable()}</section>
        <section class="st-card" aria-labelledby="stKwTitle"><h3 id="stKwTitle">Top keywords you applied to</h3>${keywordList()}</section>
      </div>`;
    $$('[data-w]', body).forEach((bar) => { bar.style.width = `${bar.dataset.w}%`; });
    drawChart();
  }

  function dayTable() {
    const perDay = data.perDay || [];
    if (!perDay.length) return '<p class="muted small">No data.</p>';
    return `<div class="st-scroll"><table class="st-tbl"><thead><tr><th scope="col">Day</th><th scope="col">Found</th><th scope="col">Applied</th></tr></thead><tbody>
      ${perDay.slice().reverse().map((day) => `<tr><th scope="row">${esc(dayLong(day.date))}</th><td>${fmtNum(day.found)}</td><td>${fmtNum(day.applied)}</td></tr>`).join('')}
    </tbody></table></div>`;
  }

  function portalTable() {
    const rows = (data.byPortal || []).slice().sort((a, b) => num(b.found) - num(a.found));
    if (!rows.length) return '<p class="muted small st-none">No jobs in this period.</p>';
    const most = Math.max(1, ...rows.map((row) => num(row.found)));
    const name = (portal) => (window.JobFinder ? window.JobFinder.portalName(portal) : portal);
    return `<table class="st-tbl st-portals"><thead><tr><th scope="col">Portal</th><th scope="col">Found</th><th scope="col">Applied</th><th scope="col">Replied</th><th scope="col">Reply rate</th></tr></thead><tbody>
      ${rows.map((row) => `<tr>
        <th scope="row">${esc(name(row.portal))}<span class="st-bar" aria-hidden="true"><span class="st-fill found" data-w="${(num(row.found) / most) * 100}"></span></span></th>
        <td>${fmtNum(row.found)}</td><td>${fmtNum(row.applied)}</td><td>${fmtNum(row.replied)}</td><td>${percent(row.replied, row.applied)}%</td></tr>`).join('')}
    </tbody></table>`;
  }

  function keywordList() {
    const rows = (data.topKeywords || []).filter((row) => row && row.keyword).slice(0, 10);
    if (!rows.length) return '<p class="muted small st-none">Apply to a few jobs to see which skills you go for most.</p>';
    const most = Math.max(1, ...rows.map((row) => num(row.applied)));
    return `<ol class="st-kw">${rows.map((row) => `
      <li><span class="st-kw-name">${esc(row.keyword)}</span><span class="st-bar" aria-hidden="true"><span class="st-fill applied" data-w="${(num(row.applied) / most) * 100}"></span></span><b>${fmtNum(row.applied)}</b><span class="sr-only"> applied</span></li>`).join('')}</ol>`;
  }

  // ---------- per-day bar chart (SVG, grouped bars, one y axis) ----------
  function niceStep(rough) {
    const power = 10 ** Math.floor(Math.log10(Math.max(rough, 1)));
    const m = rough / power;
    return Math.max(1, (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * power);
  }
  // Bar with 2px rounded top, square at the baseline.
  function barPath(x, y, width, height) {
    if (height <= 0) return '';
    const r = Math.min(2, width / 2, height);
    return `M${x},${y + height}V${y + r}Q${x},${y} ${x + r},${y}H${x + width - r}Q${x + width},${y} ${x + width},${y + r}V${y + height}Z`;
  }

  function drawChart() {
    const box = $('#stChart');
    if (!box || !data) return;
    const perDay = data.perDay || [];
    if (!perDay.length) { box.innerHTML = '<p class="muted small st-none">No jobs in this period.</p>'; return; }
    const width = Math.max(280, box.clientWidth || 640);
    const height = 220;
    const pad = { top: 10, right: 8, bottom: 24, left: 34 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;
    const most = Math.max(1, ...perDay.map((day) => Math.max(num(day.found), num(day.applied))));
    const step = niceStep(most / 4);
    const top = Math.ceil(most / step) * step;
    const y = (value) => pad.top + plotH - (num(value) / top) * plotH;
    const slot = plotW / perDay.length;
    const gap = slot > 8 ? 2 : 1; // surface gap between the two bars of a day
    const barW = Math.max(1, Math.min(18, (slot - gap) * 0.42));
    const groupW = barW * 2 + gap;
    const labelEvery = Math.ceil(perDay.length / Math.max(2, Math.floor(plotW / 70)));

    const grid = [];
    for (let value = 0; value <= top; value += step) {
      grid.push(`<line class="st-grid-line${value === 0 ? ' base' : ''}" x1="${pad.left}" x2="${width - pad.right}" y1="${y(value)}" y2="${y(value)}"/><text class="st-axis" x="${pad.left - 6}" y="${y(value) + 4}" text-anchor="end">${value}</text>`);
    }
    const bars = perDay.map((day, index) => {
      const x0 = pad.left + index * slot + (slot - groupW) / 2;
      const found = barPath(x0, y(day.found), barW, pad.top + plotH - y(day.found));
      const applied = barPath(x0 + barW + gap, y(day.applied), barW, pad.top + plotH - y(day.applied));
      const label = index % labelEvery === 0 ? `<text class="st-axis" x="${pad.left + index * slot + slot / 2}" y="${height - 6}" text-anchor="middle">${esc(dayLabel(day.date))}</text>` : '';
      return `<g>${found ? `<path class="st-mark found" d="${found}"/>` : ''}${applied ? `<path class="st-mark applied" d="${applied}"/>` : ''}${label}<rect class="st-hit" data-i="${index}" x="${pad.left + index * slot}" y="${pad.top}" width="${slot}" height="${plotH}"/></g>`;
    }).join('');
    const t = totals();
    box.innerHTML = `
      <svg class="st-svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" tabindex="0"
        aria-label="Bar chart of the last ${perDay.length} days: ${fmtNum(t.found)} jobs found and ${fmtNum(t.applied)} applied. Use the left and right arrow keys to read each day, or open the table below.">
        ${grid.join('')}${bars}<line class="st-cursor hidden" x1="0" x2="0" y1="${pad.top}" y2="${pad.top + plotH}"/>
      </svg>
      <div class="st-tip hidden" role="status" aria-live="polite"></div>`;
    box.dataset.slot = String(slot);
    box.dataset.left = String(pad.left);
    if (activeDay >= 0) showDay(activeDay);
  }

  // Tooltip for one day (mouse hover or arrow keys).
  function showDay(index) {
    const box = $('#stChart');
    const perDay = (data && data.perDay) || [];
    const tip = box && $('.st-tip', box);
    if (!tip || index < 0 || index >= perDay.length) return;
    activeDay = index;
    const day = perDay[index];
    tip.innerHTML = `<b>${esc(dayLong(day.date))}</b>${SERIES.map((s) => `<span><i class="sw ${s.cls}"></i>${esc(s.label)} <b>${fmtNum(day[s.key])}</b></span>`).join('')}`;
    tip.classList.remove('hidden');
    const slot = Number(box.dataset.slot);
    const center = Number(box.dataset.left) + index * slot + slot / 2;
    const cursor = $('.st-cursor', box);
    cursor.setAttribute('x1', center); cursor.setAttribute('x2', center);
    cursor.classList.remove('hidden');
    const left = Math.min(Math.max(center - tip.offsetWidth / 2, 0), box.clientWidth - tip.offsetWidth);
    tip.style.left = `${left}px`;
  }
  function hideDay() {
    const box = $('#stChart');
    if (!box) return;
    activeDay = -1;
    $('.st-tip', box)?.classList.add('hidden');
    $('.st-cursor', box)?.classList.add('hidden');
  }
  body.addEventListener('pointermove', (e) => {
    const hit = e.target.closest('.st-hit');
    if (hit) showDay(Number(hit.dataset.i));
  });
  body.addEventListener('pointerleave', hideDay, true);
  body.addEventListener('keydown', (e) => {
    if (!e.target.classList || !e.target.classList.contains('st-svg')) return;
    const count = ((data && data.perDay) || []).length;
    if (!count) return;
    const moves = { ArrowRight: 1, ArrowLeft: -1, Home: -Infinity, End: Infinity };
    if (!(e.key in moves)) return;
    e.preventDefault();
    const next = activeDay < 0 ? (moves[e.key] < 0 ? count - 1 : 0) : activeDay + moves[e.key];
    showDay(Math.max(0, Math.min(count - 1, next)));
  });
  body.addEventListener('focusout', (e) => { if (e.target.classList && e.target.classList.contains('st-svg')) hideDay(); });

  // The chart is drawn for its width: redraw when the popup changes size.
  let drawnWidth = 0;
  const redraw = debounce(() => {
    if (pane.classList.contains('hidden') || !data || body.clientWidth === drawnWidth) return;
    drawnWidth = body.clientWidth;
    drawChart();
  }, 150);
  if (window.ResizeObserver) new ResizeObserver(redraw).observe(body);
  else window.addEventListener('resize', redraw);

  document.addEventListener('jf:tab', (e) => { if (e.detail === 'stats') load(); });
  document.addEventListener('es:logout', () => { loadRequest += 1; data = null; body.innerHTML = ''; });
})();
