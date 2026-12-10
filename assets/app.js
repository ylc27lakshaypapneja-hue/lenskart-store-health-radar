(() => {
  'use strict';

  const PAGE_SIZE = 50;
  let DATA = null;
  let THEME_MAP = new Map();

  // State for National Table
  const tableState = {
    search: '',
    state: '',
    city: '',
    theme: '',
    band: '',
    sortKey: 'review_count',
    sortDir: 'desc',
    page: 1,
    filtered: [],
  };

  // Chart instances
  let chartMonthly = null;
  let chartThemes = null;
  let chartCities = null;

  const $ = (id) => document.getElementById(id);

  function esc(str) {
    if (str == null) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtInt(n) {
    if (n == null || Number.isNaN(n)) return '—';
    return Number(n).toLocaleString('en-IN');
  }

  function fmtNum(n, dec = 1) {
    if (n == null || Number.isNaN(n)) return '—';
    return Number(n).toFixed(dec);
  }

  function fmtDelta(n) {
    if (n == null || Number.isNaN(n)) return '<span class="delta-flat">—</span>';
    const sign = n > 0 ? '+' : '';
    const cls = n < 0 ? 'delta-neg' : n > 0 ? 'delta-pos' : 'delta-flat';
    return `<span class="${cls} mono">${sign}${n.toFixed(2)}</span>`;
  }

  function healthBand(score) {
    if (score == null) return { id: 'neutral', label: 'N/A', cls: 'pill-neutral' };
    if (score < 55) return { id: 'critical', label: 'Critical', cls: 'pill-critical' };
    if (score < 75) return { id: 'watch', label: 'Watch', cls: 'pill-watch' };
    if (score < 88) return { id: 'healthy', label: 'Healthy', cls: 'pill-healthy' };
    return { id: 'strong', label: 'Strong', cls: 'pill-strong' };
  }

  function renderThemePill(themeId) {
    if (!themeId) return '<span class="delta-flat">None flagged</span>';
    const label = THEME_MAP.get(themeId) || themeId;
    return `<span class="theme-pill">${esc(label)}</span>`;
  }

  function switchTab(tabId) {
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tabId);
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `tab-${tabId}`);
    });
    if (tabId === 'cities' && !chartCities && DATA) {
      renderCityChart();
    }
  }

  function initTabs() {
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });
  }

  function populateHeaderAndKpis() {
    const { meta, national, falling_fastest, new_stores, cities } = DATA;
    $('pull-date').textContent = meta.snapshot_date;
    $('meta-stores').textContent = fmtInt(meta.total_stores);
    $('meta-reviews').textContent = fmtInt(meta.total_sampled_reviews);
    $('footer-snapshot').textContent = `Snapshot: ${meta.snapshot_date} · ${fmtInt(meta.total_stores)} stores`;

    $('count-national').textContent = fmtInt(meta.total_stores);
    $('count-falling').textContent = fmtInt(falling_fastest.length);
    $('count-new').textContent = fmtInt(new_stores.length);
    $('count-cities').textContent = fmtInt(cities.length);

    $('kpi-health').textContent = `${fmtNum(national.median_health_score, 1)} / 100`;
    $('kpi-health-sub').textContent = `Mean ${fmtNum(national.avg_health_score, 1)} · ${fmtInt(national.health_distribution.critical)} critical, ${fmtInt(national.health_distribution.watch)} watch`;

    $('kpi-rating').textContent = `${fmtNum(national.median_rating, 2)} ★`;
    $('kpi-rating-sub').textContent = `Mean ${fmtNum(national.avg_rating, 2)}★ across ${fmtInt(meta.total_network_google_reviews)} total Google reviews`;

    $('kpi-lowstar').textContent = `${fmtNum(national.low_star_share_24m, 1)}%`;
    $('kpi-lowstar-sub').textContent = `Across ${fmtInt(meta.sampled_reviews_24m)} sampled reviews (last 24m)`;

    const flaggedPct = national.new_stores_total > 0
      ? ((national.new_stores_below_median / national.new_stores_total) * 100).toFixed(0)
      : '0';
    $('kpi-new-flagged').textContent = `${fmtInt(national.new_stores_below_median)} / ${fmtInt(national.new_stores_total)}`;
    $('kpi-new-sub').textContent = `${flaggedPct}% of 18m new stores sit below their city median`;

    $('kpi-falling').textContent = fmtInt(national.stores_falling_90d);
    $('kpi-falling-sub').textContent = `Top 50 sharpest drops detailed in Falling Fastest`;

    if (meta.llm_model) {
      $('llm-badge').textContent = `Keywords + ${meta.llm_model}`;
      $('method-llm-model').textContent = meta.llm_model;
    } else {
      $('llm-badge').textContent = 'Keywords Only';
    }
  }

  function renderOverviewCharts() {
    if (typeof Chart === 'undefined') return;

    // 1. Monthly 1-2 star share
    const monthly = DATA.monthly_low_star || [];
    const ctxM = $('chart-monthly-lowstar').getContext('2d');
    if (chartMonthly) chartMonthly.destroy();
    chartMonthly = new Chart(ctxM, {
      type: 'line',
      data: {
        labels: monthly.map((m) => m.month),
        datasets: [
          {
            label: '1–2★ Share (%) [Sample]',
            data: monthly.map((m) => m.low_star_share),
            borderColor: '#dc2626',
            backgroundColor: 'rgba(220, 38, 38, 0.10)',
            fill: true,
            tension: 0.25,
            pointRadius: 3,
            pointHoverRadius: 5,
            borderWidth: 2,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => {
                const row = monthly[ctx.dataIndex];
                return ` ${row.low_star_share}% 1–2★ (${row.low_star} of ${row.total} sampled reviews)`;
              },
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: { maxRotation: 45, font: { size: 11 } },
          },
          y: {
            beginAtZero: true,
            ticks: {
              callback: (v) => `${v}%`,
              font: { size: 11 },
            },
            grid: { color: '#f1f5f9' },
          },
        },
      },
    });

    // 2. Complaint themes bar chart
    const themes = DATA.theme_breakdown || [];
    const ctxT = $('chart-themes').getContext('2d');
    if (chartThemes) chartThemes.destroy();
    chartThemes = new Chart(ctxT, {
      type: 'bar',
      data: {
        labels: themes.map((t) => t.label),
        datasets: [
          {
            label: 'Tagged 1–3★ Sampled Reviews',
            data: themes.map((t) => t.count),
            backgroundColor: '#000042',
            hoverBackgroundColor: '#00a8b5',
            borderRadius: 6,
            barThickness: 18,
          },
        ],
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => {
                const t = themes[ctx.dataIndex];
                return ` ${fmtInt(t.count)} mentions (${t.share_of_tagged}% of tagged complaints)`;
              },
            },
          },
        },
        scales: {
          x: {
            beginAtZero: true,
            grid: { color: '#f1f5f9' },
            ticks: { font: { size: 11 } },
          },
          y: {
            grid: { display: false },
            ticks: { font: { size: 11.5 } },
          },
        },
      },
    });
  }

  function populateFilterDropdowns() {
    const states = [...new Set(DATA.stores.map((s) => s.state))].sort();
    const stateOptions = states.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('');
    $('filter-state').innerHTML = `<option value="">All States / UTs (${states.length})</option>${stateOptions}`;
    $('falling-state-filter').innerHTML = `<option value="">All States</option>${stateOptions}`;
    $('new-state-filter').innerHTML = `<option value="">All States</option>${stateOptions}`;

    const themeOptions = DATA.themes.map((t) => `<option value="${esc(t.id)}">${esc(t.label)}</option>`).join('');
    $('filter-theme').innerHTML = `<option value="">All Complaint Themes</option>${themeOptions}`;
    $('falling-theme-filter').innerHTML = `<option value="">All Driving Themes</option>${themeOptions}`;

    updateCityFilterOptions('');
  }

  function updateCityFilterOptions(selectedState) {
    const citiesSet = new Set();
    for (const s of DATA.stores) {
      if (!selectedState || s.state === selectedState) citiesSet.add(s.city);
    }
    const cities = [...citiesSet].sort();
    const currentCity = $('filter-city').value;
    $('filter-city').innerHTML =
      `<option value="">All Cities (${cities.length})</option>` +
      cities.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
    if (cities.includes(currentCity)) {
      $('filter-city').value = currentCity;
    } else {
      tableState.city = '';
    }
  }

  function applyNationalFiltersAndSort() {
    const q = tableState.search.trim().toLowerCase();
    const filtered = DATA.stores.filter((s) => {
      if (tableState.state && s.state !== tableState.state) return false;
      if (tableState.city && s.city !== tableState.city) return false;
      if (tableState.theme && s.top_theme !== tableState.theme) return false;
      if (tableState.band) {
        const b = healthBand(s.health_score).id;
        if (b !== tableState.band) return false;
      }
      if (q) {
        const hay = `${s.name} ${s.code} ${s.city} ${s.state}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const { sortKey, sortDir } = tableState;
    const mult = sortDir === 'asc' ? 1 : -1;
    filtered.sort((a, b) => {
      const av = a[sortKey];
      const bv = b[sortKey];
      if (av == null && bv == null) return (b.review_count || 0) - (a.review_count || 0);
      if (av == null) return 1;
      if (bv == null) return -1;
      let cmp = typeof av === 'string' ? av.localeCompare(bv) * mult : (av - bv) * mult;
      if (cmp === 0 && sortKey !== 'review_count') {
        cmp = (b.review_count || 0) - (a.review_count || 0);
      }
      if (cmp === 0 && sortKey !== 'health_score') {
        cmp = (b.health_score ?? -1) - (a.health_score ?? -1);
      }
      return cmp;
    });

    tableState.filtered = filtered;
    const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    if (tableState.page > totalPages) tableState.page = 1;
    renderNationalTable();
  }

  function renderNationalTable() {
    const rows = tableState.filtered;
    const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
    const start = (tableState.page - 1) * PAGE_SIZE;
    const slice = rows.slice(start, start + PAGE_SIZE);

    const tbody = $('national-tbody');
    if (slice.length === 0) {
      tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;padding:28px;color:#64748b;">No stores match the current filters.</td></tr>';
    } else {
      tbody.innerHTML = slice.map((s) => {
        const band = healthBand(s.health_score);
        const mapsHtml = s.maps_url
          ? `<a class="store-link" href="${esc(s.maps_url)}" target="_blank" rel="noopener noreferrer">Maps ↗</a>`
          : '';
        const newTag = s.is_new_18m ? `<span class="pill pill-watch" style="font-size:10px;padding:1px 6px;">New 18m</span>` : '';
        return `
          <tr>
            <td>
              <div class="store-name">${esc(s.name)} ${newTag}</div>
              <div class="store-meta">
                <span class="mono">${esc(s.code)}</span>
                ${s.store_type ? `<span>· ${esc(s.store_type)}</span>` : ''}
                ${mapsHtml ? `<span>· ${mapsHtml}</span>` : ''}
              </div>
            </td>
            <td>
              <div style="font-weight:500;">${esc(s.city)}</div>
              <div style="font-size:11.5px;color:#64748b;">${esc(s.state)}</div>
            </td>
            <td class="num">
              <span class="pill ${band.cls} mono">${fmtNum(s.health_score, 1)}</span>
            </td>
            <td class="num">${fmtDelta(s.delta_90d)}</td>
            <td class="num mono">${s.rating != null ? `${fmtNum(s.rating, 1)} ★` : '—'}</td>
            <td class="num mono">${fmtNum(s.low_star_share, 0)}%</td>
            <td>${renderThemePill(s.top_theme)}</td>
            <td class="num">
              <div class="mono" style="font-weight:600;">${fmtInt(s.review_count)}</div>
              <div style="font-size:11px;color:#64748b;">${s.sampled_reviews} sampled</div>
            </td>
          </tr>
        `;
      }).join('');
    }

    $('pagination-info').textContent = `Showing ${rows.length ? start + 1 : 0}–${Math.min(start + PAGE_SIZE, rows.length)} of ${fmtInt(rows.length)} stores (sample)`;
    $('page-indicator').textContent = `${tableState.page} / ${totalPages}`;
    $('btn-prev-page').disabled = tableState.page <= 1;
    $('btn-next-page').disabled = tableState.page >= totalPages;

    document.querySelectorAll('#national-table th.sortable').forEach((th) => {
      th.classList.remove('sorted-asc', 'sorted-desc');
      if (th.dataset.sort === tableState.sortKey) {
        th.classList.add(tableState.sortDir === 'asc' ? 'sorted-asc' : 'sorted-desc');
      }
    });
  }

  function exportFilteredCsv() {
    const cols = ['code', 'name', 'city', 'state', 'health_score', 'delta_90d', 'delta_365d', 'rating', 'low_star_share', 'top_theme', 'review_count', 'sampled_reviews', 'opening_date'];
    const lines = [cols.join(',')];
    for (const s of tableState.filtered) {
      lines.push(cols.map((c) => {
        const v = s[c] == null ? '' : String(s[c]);
        return v.includes(',') || v.includes('"') ? `"${v.replace(/"/g, '""')}"` : v;
      }).join(','));
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `lenskart-store-health-sample-${DATA.meta.snapshot_date}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function bindNationalTableControls() {
    $('filter-search').addEventListener('input', (e) => {
      tableState.search = e.target.value;
      tableState.page = 1;
      applyNationalFiltersAndSort();
    });
    $('filter-state').addEventListener('change', (e) => {
      tableState.state = e.target.value;
      updateCityFilterOptions(tableState.state);
      tableState.page = 1;
      applyNationalFiltersAndSort();
    });
    $('filter-city').addEventListener('change', (e) => {
      tableState.city = e.target.value;
      tableState.page = 1;
      applyNationalFiltersAndSort();
    });
    $('filter-theme').addEventListener('change', (e) => {
      tableState.theme = e.target.value;
      tableState.page = 1;
      applyNationalFiltersAndSort();
    });
    $('filter-band').addEventListener('change', (e) => {
      tableState.band = e.target.value;
      tableState.page = 1;
      applyNationalFiltersAndSort();
    });
    $('btn-reset-filters').addEventListener('click', () => {
      tableState.search = '';
      tableState.state = '';
      tableState.city = '';
      tableState.theme = '';
      tableState.band = '';
      tableState.page = 1;
      $('filter-search').value = '';
      $('filter-state').value = '';
      updateCityFilterOptions('');
      $('filter-city').value = '';
      $('filter-theme').value = '';
      $('filter-band').value = '';
      applyNationalFiltersAndSort();
    });
    $('btn-export-csv').addEventListener('click', exportFilteredCsv);
    $('btn-prev-page').addEventListener('click', () => {
      if (tableState.page > 1) {
        tableState.page--;
        renderNationalTable();
      }
    });
    $('btn-next-page').addEventListener('click', () => {
      const totalPages = Math.ceil(tableState.filtered.length / PAGE_SIZE);
      if (tableState.page < totalPages) {
        tableState.page++;
        renderNationalTable();
      }
    });

    document.querySelectorAll('#national-table th.sortable').forEach((th) => {
      th.addEventListener('click', () => {
        const key = th.dataset.sort;
        if (tableState.sortKey === key) {
          tableState.sortDir = tableState.sortDir === 'asc' ? 'desc' : 'asc';
        } else {
          tableState.sortKey = key;
          tableState.sortDir = (key === 'name' || key === 'city' || key === 'health_score' || key === 'delta_90d') ? 'asc' : 'desc';
        }
        tableState.page = 1;
        applyNationalFiltersAndSort();
      });
    });
  }

  // TAB 2: FALLING FASTEST
  function renderFallingFastest() {
    const themeFilter = $('falling-theme-filter').value;
    const stateFilter = $('falling-state-filter').value;

    const list = (DATA.falling_fastest || []).filter((s) => {
      if (themeFilter && s.driving_theme !== themeFilter) return false;
      if (stateFilter && s.state !== stateFilter) return false;
      return true;
    });

    const grid = $('falling-grid');
    if (list.length === 0) {
      grid.innerHTML = '<div class="card" style="grid-column:1/-1;text-align:center;color:#64748b;">No stores in the Top 50 match that filter.</div>';
      return;
    }

    grid.innerHTML = list.map((s, idx) => {
      const band = healthBand(s.health_score);
      const quotesHtml = (s.quotes || []).length > 0
        ? s.quotes.map((q) => {
            const isLow = q.rating != null && q.rating <= 2;
            const qThemes = (q.themes || []).map((t) => THEME_MAP.get(t) || t).join(', ');
            return `
              <div class="quote-box ${isLow ? 'quote-box-low' : ''}">
                <div class="quote-meta">
                  <strong class="mono">${q.rating != null ? `${q.rating}★` : '—'} · ${esc(q.date || 'Undated')}</strong>
                  <span>${qThemes ? esc(qThemes) : 'Sampled quote'}</span>
                </div>
                <p class="quote-text">“${esc(q.text)}”</p>
              </div>
            `;
          }).join('')
        : '<div class="quote-box"><p class="quote-text" style="color:#64748b;">No text excerpt available in sampled reviews.</p></div>';

      return `
        <article class="falling-card">
          <div class="falling-head">
            <div class="falling-title-wrap">
              <span class="falling-rank mono">#${idx + 1}</span>
              <div>
                <h3 class="falling-title">${esc(s.name)}</h3>
                <div class="falling-loc">${esc(s.city)}, ${esc(s.state)} · <span class="mono">${esc(s.code)}</span>${s.maps_url ? ` · <a class="store-link" href="${esc(s.maps_url)}" target="_blank" rel="noopener noreferrer">Maps ↗</a>` : ''}</div>
              </div>
            </div>
            <span class="pill pill-critical mono" title="90d sampled mean minus overall rating">${fmtNum(s.delta_90d, 2)} ★ (90d)</span>
          </div>

          <div class="falling-metrics">
            <span>Overall: <strong class="mono">${fmtNum(s.rating, 1)}★</strong></span>
            <span>· 90d Sample: <strong class="mono text-danger">${fmtNum(s.r90_mean, 1)}★</strong> (${s.r90_count} rev)</span>
            <span>· Health: <span class="pill ${band.cls} mono">${fmtNum(s.health_score, 1)}</span></span>
            <span>· Reviews: <strong class="mono">${fmtInt(s.review_count)}</strong></span>
          </div>

          <div style="display:flex;align-items:center;gap:8px;font-size:12px;">
            <span style="color:#64748b;font-weight:600;">Driving Theme:</span>
            ${renderThemePill(s.driving_theme)}
          </div>

          <div class="quotes-list">${quotesHtml}</div>
        </article>
      `;
    }).join('');
  }

  // TAB 3: NEW STORES (18 MONTHS)
  function renderNewStores() {
    const onlyFlagged = $('new-only-flagged').checked;
    const sourceFilter = $('new-source-filter').value;
    const stateFilter = $('new-state-filter').value;
    const q = $('new-search').value.trim().toLowerCase();

    const allNew = DATA.new_stores || [];
    const flaggedCount = allNew.filter((s) => s.below_city_median).length;
    const confirmedCount = allNew.filter((s) => s.new_store_source === 'confirmed').length;
    const inferredCount = allNew.filter((s) => s.new_store_source === 'inferred').length;

    $('new-store-stats').innerHTML = `
      <div class="mini-stat"><span class="mini-stat-label">Total New (18m)</span><span class="mini-stat-val mono">${fmtInt(allNew.length)}</span></div>
      <div class="mini-stat"><span class="mini-stat-label">Flagged Below Median</span><span class="mini-stat-val mono text-danger">${fmtInt(flaggedCount)}</span></div>
      <div class="mini-stat"><span class="mini-stat-label">Confirmed / Inferred</span><span class="mini-stat-val mono">${fmtInt(confirmedCount)} / ${fmtInt(inferredCount)}</span></div>
    `;

    const filtered = allNew.filter((s) => {
      if (onlyFlagged && !s.below_city_median) return false;
      if (sourceFilter !== 'all' && s.new_store_source !== sourceFilter) return false;
      if (stateFilter && s.state !== stateFilter) return false;
      if (q && !`${s.name} ${s.city} ${s.state} ${s.code}`.toLowerCase().includes(q)) return false;
      return true;
    });

    const tbody = $('new-stores-tbody');
    if (filtered.length === 0) {
      tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;padding:28px;color:#64748b;">No new stores match the current filter.</td></tr>';
      return;
    }

    tbody.innerHTML = filtered.map((s) => {
      const band = healthBand(s.health_score);
      const statusPill = s.below_city_median
        ? '<span class="pill pill-critical">Below Median</span>'
        : '<span class="pill pill-strong">At / Above</span>';
      const openBadge = s.new_store_source === 'confirmed'
        ? `<span class="mono" style="font-size:12px;">${esc(s.opening_date)}</span><div style="font-size:10.5px;color:#059669;">Locator date</div>`
        : `<span style="font-size:12px;color:#64748b;">Inferred &lt;18m</span><div style="font-size:10.5px;color:#94a3b8;">Low vol + recent</div>`;

      return `
        <tr>
          <td>${statusPill}</td>
          <td>
            <div class="store-name">${esc(s.name)}</div>
            <div class="store-meta">
              <span class="mono">${esc(s.code)}</span>
              ${s.maps_url ? `· <a class="store-link" href="${esc(s.maps_url)}" target="_blank" rel="noopener noreferrer">Maps ↗</a>` : ''}
            </div>
          </td>
          <td>
            <div style="font-weight:500;">${esc(s.city)}</div>
            <div style="font-size:11.5px;color:#64748b;">${esc(s.state)}</div>
          </td>
          <td>${openBadge}</td>
          <td class="num mono" style="font-weight:700;">${s.rating != null ? `${fmtNum(s.rating, 1)} ★` : '—'}</td>
          <td class="num mono">${s.city_median_rating != null ? `${fmtNum(s.city_median_rating, 2)} ★` : '—'}</td>
          <td class="num">${fmtDelta(s.delta_vs_city_median)}</td>
          <td class="num"><span class="pill ${band.cls} mono">${fmtNum(s.health_score, 1)}</span></td>
          <td class="num mono">${fmtInt(s.review_count)}</td>
          <td>${renderThemePill(s.top_theme)}</td>
        </tr>
      `;
    }).join('');
  }

  // TAB 4: CITY VIEW
  function renderCityChart() {
    if (typeof Chart === 'undefined') return;
    const top25 = (DATA.cities || []).slice(0, 25);
    const ctx = $('chart-city-dist').getContext('2d');
    if (chartCities) chartCities.destroy();

    const pct = (part, total) => (total > 0 ? Number(((part / total) * 100).toFixed(1)) : 0);

    chartCities = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: top25.map((c) => `${c.city} (${c.store_count})`),
        datasets: [
          { label: 'Critical (<55)', data: top25.map((c) => pct(c.buckets.critical, c.store_count)), backgroundColor: '#dc2626' },
          { label: 'Watch (55–74)', data: top25.map((c) => pct(c.buckets.watch, c.store_count)), backgroundColor: '#f59e0b' },
          { label: 'Healthy (75–87)', data: top25.map((c) => pct(c.buckets.healthy, c.store_count)), backgroundColor: '#0ea5e9' },
          { label: 'Strong (88+)', data: top25.map((c) => pct(c.buckets.strong, c.store_count)), backgroundColor: '#10b981' },
        ],
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => ` ${ctx.dataset.label}: ${ctx.raw}% of stores`,
            },
          },
        },
        scales: {
          x: {
            stacked: true,
            max: 100,
            ticks: { callback: (v) => `${v}%`, font: { size: 11 } },
            grid: { color: '#f1f5f9' },
          },
          y: {
            stacked: true,
            grid: { display: false },
            ticks: { font: { size: 11.5 } },
          },
        },
      },
    });
  }

  function renderCitiesTable() {
    const q = $('city-search').value.trim().toLowerCase();
    const minStores = Number($('city-min-stores').value || 1);

    const list = (DATA.cities || []).filter((c) => {
      if (c.store_count < minStores) return false;
      if (q && !`${c.city} ${c.state}`.toLowerCase().includes(q)) return false;
      return true;
    });

    const tbody = $('cities-tbody');
    if (list.length === 0) {
      tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;padding:28px;color:#64748b;">No cities match that filter.</td></tr>';
      return;
    }

    tbody.innerHTML = list.map((c) => {
      const band = healthBand(c.median_health);
      const t = c.store_count || 1;
      const pCrit = ((c.buckets.critical / t) * 100).toFixed(1);
      const pWatch = ((c.buckets.watch / t) * 100).toFixed(1);
      const pHealth = ((c.buckets.healthy / t) * 100).toFixed(1);
      const pStrong = ((c.buckets.strong / t) * 100).toFixed(1);

      return `
        <tr class="clickable-row" data-city="${esc(c.city)}" data-state="${esc(c.state)}" title="Click to filter National Table by ${esc(c.city)}">
          <td>
            <div style="font-weight:600;">${esc(c.city)}</div>
            <div style="font-size:11.5px;color:#64748b;">${esc(c.state)}</div>
          </td>
          <td class="num mono" style="font-weight:700;">${fmtInt(c.store_count)}</td>
          <td class="num mono">${c.median_rating != null ? `${fmtNum(c.median_rating, 2)} ★` : '—'}</td>
          <td class="num"><span class="pill ${band.cls} mono">${fmtNum(c.median_health, 1)}</span></td>
          <td>
            <div class="dist-bar" title="Critical: ${c.buckets.critical}, Watch: ${c.buckets.watch}, Healthy: ${c.buckets.healthy}, Strong: ${c.buckets.strong}">
              <div class="dist-seg-critical" style="width:${pCrit}%"></div>
              <div class="dist-seg-watch" style="width:${pWatch}%"></div>
              <div class="dist-seg-healthy" style="width:${pHealth}%"></div>
              <div class="dist-seg-strong" style="width:${pStrong}%"></div>
            </div>
            <div class="dist-labels mono">
              <span>C:${c.buckets.critical}</span>
              <span>W:${c.buckets.watch}</span>
              <span>H:${c.buckets.healthy}</span>
              <span>S:${c.buckets.strong}</span>
            </div>
          </td>
          <td class="num mono">${fmtNum(c.low_star_share, 1)}%</td>
          <td>${renderThemePill(c.top_theme)}</td>
          <td class="num mono">${c.new_stores_below_median > 0 ? `<span class="pill pill-critical">${c.new_stores_below_median} / ${c.new_stores_count}</span>` : `<span class="delta-flat">${c.new_stores_count}</span>`}</td>
        </tr>
      `;
    }).join('');

    tbody.querySelectorAll('tr.clickable-row').forEach((tr) => {
      tr.addEventListener('click', () => {
        const city = tr.dataset.city;
        const state = tr.dataset.state;
        tableState.state = state;
        $('filter-state').value = state;
        updateCityFilterOptions(state);
        tableState.city = city;
        $('filter-city').value = city;
        tableState.page = 1;
        applyNationalFiltersAndSort();
        switchTab('national');
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    });
  }

  // TAB 5: METHODOLOGY
  function renderMethodology() {
    const m = DATA.meta;
    $('method-sampled-list').innerHTML = `
      <li><strong>Snapshot Date:</strong> <span class="mono">${esc(m.snapshot_date)}</span> (generated ${esc(m.generated_at.slice(0, 16).replace('T', ' '))} UTC).</li>
      <li><strong>Store Universe:</strong> <strong>${fmtInt(m.total_stores)}</strong> active Lenskart stores across <strong>${fmtInt(m.unique_cities)}</strong> cities and <strong>${fmtInt(m.unique_states)}</strong> States/UTs pulled from <code>lenskart.com/stores</code>.</li>
      <li><strong>Google Places Coverage:</strong> Live Google Maps ratings and total review counts matched for <strong>${fmtInt(m.stores_with_live_google_data)}</strong> stores (${((m.stores_with_live_google_data / m.total_stores) * 100).toFixed(1)}%), representing <strong>${fmtInt(m.total_network_google_reviews)}</strong> cumulative public Google reviews.</li>
      <li><strong>Sampled Reviews Analyzed:</strong> <strong>${fmtInt(m.total_sampled_reviews)}</strong> public reviews fetched via Google Places API (New), of which <strong>${fmtInt(m.sampled_reviews_24m)}</strong> fall in the last 24 months.</li>
      <li><strong>Theme Tagging Coverage:</strong> <strong>${fmtInt(m.keyword_tagged_reviews)}</strong> reviews matched deterministic keywords; <strong>${fmtInt(m.llm_classified_reviews)}</strong> low/mid-star text reviews were additionally classified via <code>${esc(m.llm_model || 'keyword fallback')}</code>.</li>
      <li><strong>New Store Cohort (18m):</strong> <strong>${fmtInt(m.confirmed_new_stores_18m)}</strong> stores with confirmed locator opening dates in the last 18 months + <strong>${fmtInt(m.inferred_new_stores_18m)}</strong> inferred low-volume recent stores.</li>
    `;
  }

  async function init() {
    initTabs();
    try {
      const res = await fetch('data/dashboard-data.json');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      DATA = await res.json();
      THEME_MAP = new Map((DATA.themes || []).map((t) => [t.id, t.label]));

      populateHeaderAndKpis();
      populateFilterDropdowns();
      renderOverviewCharts();
      bindNationalTableControls();
      applyNationalFiltersAndSort();

      $('falling-theme-filter').addEventListener('change', renderFallingFastest);
      $('falling-state-filter').addEventListener('change', renderFallingFastest);
      renderFallingFastest();

      $('new-only-flagged').addEventListener('change', renderNewStores);
      $('new-source-filter').addEventListener('change', renderNewStores);
      $('new-state-filter').addEventListener('change', renderNewStores);
      $('new-search').addEventListener('input', renderNewStores);
      renderNewStores();

      $('city-search').addEventListener('input', renderCitiesTable);
      $('city-min-stores').addEventListener('change', renderCitiesTable);
      renderCitiesTable();

      renderMethodology();
    } catch (err) {
      console.error('Failed to load dashboard data:', err);
      document.querySelector('.main-content').innerHTML = `
        <div class="card" style="border-left:4px solid #dc2626;">
          <h2>Could not load <code>data/dashboard-data.json</code></h2>
          <p class="card-sub">Run the standalone data pipeline (<code>scripts/run-monthly-refresh.sh</code>) and serve this directory over HTTP (e.g. <code>python3 -m http.server 8080</code>).</p>
        </div>
      `;
    }
  }

  window.addEventListener('DOMContentLoaded', init);
})();
