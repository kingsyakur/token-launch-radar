/* Token Launch Radar — the board page. Reads window.RADAR (written beside this file's parent by
   main.ts from the same scored board) and renders: the ranked pre-token board, a detail drawer per
   protocol with the full model breakdown and farm plan, filters, sorting, and a live-token peer
   context view. No framework, no fetch, no network: every byte shown ships in data.js. */
(function () {
  'use strict';

  var DATA = window.RADAR;
  var app = document.getElementById('radar');
  if (!DATA || !app) return;

  var state = { q: '', cat: 'all', chain: 'all', origin: 'all', tab: 'board', sort: 'rank', dir: -1, sel: null };

  // ---------------------------------------------------------------- helpers

  function el(tag, attrs) {
    var n = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined) return;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v);
    });
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c === null || c === undefined) continue;
      if (Array.isArray(c)) c.forEach(function (x) { if (x) n.appendChild(x); });
      else if (typeof c === 'string') n.appendChild(document.createTextNode(c));
      else n.appendChild(c);
    }
    return n;
  }

  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    var a = Math.abs(n);
    if (a >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return '$' + Math.round(n);
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(d) {
    if (d === null || d === undefined) return 'unknown';
    if (d >= 730) return (d / 365.25).toFixed(1) + 'y';
    if (d >= 60) return Math.round(d / 30.44) + 'mo';
    return Math.round(d) + 'd';
  }
  function fmtMult(n) { return n === null || n === undefined ? 'n/a' : n.toFixed(3) + 'x'; }
  function catOf(r) { return r.category || 'Uncategorised'; }
  function chainsOf(r) { return r.chains && r.chains.length ? r.chains.join(', ') : 'no chain listed'; }

  // The page's own agreement check: it re-derives the implied value from the multipliers the board
  // carries and compares it to implied_value_usd, so a reader can see the numbers and the code agree.
  // The board's multipliers are printed to six decimals, so agreement is judged within a rounding's
  // reach, not to the last dollar.
  function recomputed(row) {
    var v = row.tvl_usd * row.model.multiple * row.model.growth_multiplier * row.model.maturity_multiplier;
    return Math.max(1, Math.round(v));
  }
  function agrees(row) {
    return Math.abs(recomputed(row) - row.implied_value_usd) <= Math.max(2, row.implied_value_usd * 0.001);
  }

  // ---------------------------------------------------------------- url state

  function readHash() {
    var p = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    if (p.get('q')) state.q = p.get('q');
    if (p.get('cat')) state.cat = p.get('cat');
    if (p.get('chain')) state.chain = p.get('chain');
    if (p.get('origin')) state.origin = p.get('origin');
    if (p.get('tab')) state.tab = p.get('tab');
    if (p.get('sort')) { var s = p.get('sort').split('.'); state.sort = s[0]; state.dir = s[1] === 'asc' ? 1 : -1; }
    if (p.get('p')) state.sel = p.get('p');
  }
  function writeHash() {
    var p = new URLSearchParams();
    if (state.q) p.set('q', state.q);
    if (state.cat !== 'all') p.set('cat', state.cat);
    if (state.chain !== 'all') p.set('chain', state.chain);
    if (state.origin !== 'all') p.set('origin', state.origin);
    if (state.tab !== 'board') p.set('tab', state.tab);
    if (state.sort !== 'rank' || state.dir !== -1) p.set('sort', state.sort + (state.dir < 0 ? '.desc' : '.asc'));
    if (state.sel) p.set('p', state.sel);
    var h = p.toString();
    window.history.replaceState(null, '', h ? '#' + h : window.location.pathname);
  }

  // ---------------------------------------------------------------- data views

  function filtered() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.origin !== 'all' && r.origin !== state.origin) return false;
      if (state.cat !== 'all' && catOf(r) !== state.cat) return false;
      if (state.chain !== 'all' && (r.chains || []).indexOf(state.chain) < 0) return false;
      if (!q) return true;
      var hay = [r.name, r.slug, catOf(r), (r.chains || []).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }

  function sortRows(list) {
    var key = state.sort, dir = state.dir;
    return list.slice().sort(function (a, b) {
      var av, bv;
      if (key === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
      else if (key === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
      else if (key === 'growth') { av = a.change_7d === null ? -Infinity : a.change_7d; bv = b.change_7d === null ? -Infinity : b.change_7d; }
      else if (key === 'age') { av = a.age_days === null ? Infinity : a.age_days; bv = b.age_days === null ? Infinity : b.age_days; }
      else if (key === 'mult') { av = a.model.multiple; bv = b.model.multiple; }
      else { av = a.rank; bv = b.rank; }
      if (key === 'rank') { av = a.implied_value_usd; bv = b.implied_value_usd; }
      if (av < bv) return -dir;
      if (av > bv) return dir;
      return a.slug < b.slug ? -1 : 1;
    });
  }

  // ---------------------------------------------------------------- chrome

  function masthead() {
    return el('header', { class: 'mast' },
      el('div', { class: 'brand' },
        el('span', { class: 'blip', 'aria-hidden': 'true' }),
        el('div', null,
          el('b', { text: 'Token Launch Radar' }),
          el('br'),
          el('small', { text: 'pre-token protocols · ranked by implied value' }))),
      el('div', { class: 'mast-meta' },
        el('span', { text: 'snapshot ' + DATA.as_of }),
        el('span', { text: 'DefiLlama /protocols' }),
        el('span', { text: 'model ' + DATA.model_version })));
  }

  function lede() {
    var st = DATA.stats;
    return el('section', { class: 'lede' },
      el('div', null,
        el('h1', { text: st.board + ' protocols with no token on record, ranked' }),
        el('p', { text: 'All ' + st.watchlist + ' watchlist protocols at or above $' + Math.round(DATA.floor_usd / 1e6) +
          'M TVL are covered, plus ' + st.discovery + ' discoveries the same exclusion rules surface below and around the floor. ' +
          'Implied value is this entry\'s own estimate — a circulating market-cap analogue conditional on a launch, ' +
          'calibrated on ' + st.peers + ' snapshot peers whose tokens already trade. It is not a promise, an FDV, or a launch prediction.' })),
      el('div', { class: 'stats' },
        el('div', { class: 'stat' }, el('span', { text: 'watchlist covered' }), el('b', null, el('em', { text: st.watchlist + '/' + st.watchlist }))),
        el('div', { class: 'stat' }, el('span', { text: 'board rows ranked' }), el('b', { text: String(st.board) })),
        el('div', { class: 'stat' }, el('span', { text: 'below-floor discoveries' }), el('b', { text: String(st.discovery) })),
        el('div', { class: 'stat' }, el('span', { text: 'peer median mcap/TVL' }), el('b', { text: DATA.stats.global_median.toFixed(3) + 'x' }))));
  }

  function uniq(list) { return Array.from(new Set(list)); }

  function controls() {
    var cats = uniq(DATA.rows.map(catOf)).sort();
    var chains = uniq(DATA.rows.reduce(function (acc, r) { return acc.concat(r.chains || []); }, [])).sort();

    var search = el('input', { type: 'search', id: 'f-q', placeholder: 'name, slug, chain…', value: state.q, 'aria-label': 'Search protocols' });
    search.addEventListener('input', function () { state.q = search.value; writeHash(); renderBoard(); });
    var catSel = el('select', { id: 'f-cat', 'aria-label': 'Filter by category' },
      [el('option', { value: 'all', text: 'All categories' })].concat(
        cats.map(function (c) { return el('option', { value: c, text: c, selected: c === state.cat ? 'selected' : null }); })));
    catSel.addEventListener('change', function () { state.cat = catSel.value; writeHash(); renderBoard(); });
    var chainSel = el('select', { id: 'f-chain', 'aria-label': 'Filter by chain' },
      [el('option', { value: 'all', text: 'All chains' })].concat(
        chains.map(function (c) { return el('option', { value: c, text: c, selected: c === state.chain ? 'selected' : null }); })));
    chainSel.addEventListener('change', function () { state.chain = chainSel.value; writeHash(); renderBoard(); });
    var orgSel = el('select', { id: 'f-org', 'aria-label': 'Filter by origin' },
      ['all', 'watchlist', 'discovery'].map(function (o) {
        return el('option', { value: o, text: o === 'all' ? 'Watchlist + discoveries' : o === 'watchlist' ? 'Watchlist only' : 'Discoveries only', selected: o === state.origin ? 'selected' : null });
      }));
    orgSel.addEventListener('change', function () { state.origin = orgSel.value; writeHash(); renderBoard(); });

    function tabBtn(id, label) {
      return el('button', { type: 'button', 'aria-pressed': state.tab === id ? 'true' : 'false', text: label,
        onclick: function () { state.tab = id; writeHash(); renderAll(); } });
    }
    var reset = el('button', { class: 'reset', type: 'button', text: 'Reset',
      onclick: function () { state.q = ''; state.cat = 'all'; state.chain = 'all'; state.origin = 'all'; writeHash(); renderAll(); } });

    return el('div', { class: 'controls' },
      el('div', { class: 'field' }, el('label', { for: 'f-q', text: 'Search' }), search),
      el('div', { class: 'field' }, el('label', { for: 'f-cat', text: 'Category' }), catSel),
      el('div', { class: 'field' }, el('label', { for: 'f-chain', text: 'Chain' }), chainSel),
      el('div', { class: 'field' }, el('label', { for: 'f-org', text: 'Origin' }), orgSel),
      el('div', { class: 'field' }, el('span', { class: 'lab', text: 'View' }),
        el('div', { class: 'seg' }, tabBtn('board', 'Pre-token board'), tabBtn('peers', 'Live-token peers'))),
      reset,
      el('span', { class: 'count', id: 'row-count' }));
  }

  function sortTh(key, label) {
    var on = state.sort === key;
    return el('th', { scope: 'col', 'aria-sort': on ? (state.dir < 0 ? 'descending' : 'ascending') : 'none' },
      el('button', { type: 'button', onclick: function () {
        if (state.sort === key) state.dir = -state.dir; else { state.sort = key; state.dir = key === 'name' ? 1 : -1; }
        writeHash(); renderBoard();
      } }, label, on ? el('span', { 'aria-hidden': 'true', text: state.dir < 0 ? ' ▼' : ' ▲' }) : null));
  }

  // ---------------------------------------------------------------- board

  function boardPanel() {
    var list = sortRows(filtered());
    var count = document.getElementById('row-count');
    if (count) count.textContent = list.length + ' of ' + DATA.rows.length + ' rows';

    var holder = document.getElementById('board-holder');
    holder.textContent = '';
    if (list.length === 0) {
      holder.appendChild(el('div', { class: 'panel' }, el('div', { class: 'empty' },
        el('h2', { text: 'No protocol matches that filter' }),
        el('p', { text: 'Clear the search or widen the filters to see the board again.' }),
        el('button', { class: 'reset', type: 'button', text: 'Clear filters',
          onclick: function () { state.q = ''; state.cat = 'all'; state.chain = 'all'; state.origin = 'all'; writeHash(); renderAll(); } }))));
      return;
    }

    var max = list[0] ? Math.max.apply(null, list.map(function (r) { return r.implied_value_usd; })) : 1;
    var tbody = el('tbody');
    list.forEach(function (r) {
      var g = r.change_7d;
      var tr = el('tr', {
        class: 'r' + r.rank + (state.sel === r.slug ? ' sel' : ''),
        tabindex: '0',
        onclick: function () { openDetail(r.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } }
      },
        el('td', { class: 'num rank', text: String(r.rank) }),
        el('td', null, el('div', { class: 'pname' },
          el('b', { text: r.name }),
          el('small', { text: catOf(r) + ' · ' + (r.chains && r.chains.length ? r.chains.slice(0, 3).join(', ') : '—') }))),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + (g === null ? 'na' : g >= 0 ? 'pos' : 'neg'), text: fmtPct(g) }),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', { class: 'num', text: fmtMult(r.model.multiple) }),
        el('td', null, el('div', { class: 'val' },
          el('div', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(2, Math.round(100 * r.implied_value_usd / max)) + '%' })),
          el('span', { class: 'num', text: fmtUsd(r.implied_value_usd) }))),
        el('td', { class: 'band', text: fmtUsd(r.band_low_usd) + ' – ' + fmtUsd(r.band_high_usd) }),
        el('td', null, el('span', { class: 'conf ' + r.model.confidence, title: 'Estimate confidence from peer depth and missing inputs' }, el('i'), r.model.confidence)),
        el('td', null, el('span', { class: 'tag ' + (r.origin === 'watchlist' ? 'w' : 'd'), text: r.origin })));
      tbody.appendChild(tr);
    });

    holder.appendChild(el('div', { class: 'panel' }, el('div', { class: 'table-wrap' },
      el('table', null,
        el('caption', { text: 'Pre-token protocols by implied value. Every row opens a model breakdown and farm plan. Rank is canonical: sorting never renumbers it.' }),
        el('thead', null, el('tr', null,
          sortTh('rank', 'Rank'), sortTh('name', 'Protocol'), sortTh('tvl', 'TVL'),
          sortTh('growth', '7d Δ'), sortTh('age', 'Tracked'), sortTh('mult', 'Multiple'),
          el('th', { scope: 'col', text: 'Implied value' }), el('th', { scope: 'col', text: 'Band p25–p75' }),
          el('th', { scope: 'col', text: 'Conf.' }), el('th', { scope: 'col', text: 'Origin' }))),
        tbody))));
  }

  function peersPanel() {
    var count = document.getElementById('row-count');
    if (count) count.textContent = DATA.peers.length + ' live-token peers shown';
    var holder = document.getElementById('board-holder');
    holder.textContent = '';
    var tbody = el('tbody');
    DATA.peers.forEach(function (r) {
      tbody.appendChild(el('tr', null,
        el('td', null, el('span', { class: 'tag live', text: 'trades' })),
        el('td', null, el('div', { class: 'pname' }, el('b', { text: r.name }), el('small', { text: catOf(r) + ' · ' + (r.chains && r.chains.length ? r.chains.slice(0, 3).join(', ') : '—') }))),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + (r.change_7d === null ? 'na' : r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) }),
        el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        el('td', { class: 'num', text: r.ratio === null ? 'n/a' : r.ratio.toFixed(3) + 'x' })));
    });
    holder.appendChild(el('div', { class: 'panel' }, el('div', { class: 'table-wrap' },
      el('table', null,
        el('caption', { text: 'Peers whose tokens already trade. Their mcap/TVL ratios calibrate the multiple behind every implied value; they are context, never ranked.' }),
        el('thead', null, el('tr', null,
          el('th', { scope: 'col', text: 'Status' }), el('th', { scope: 'col', text: 'Protocol' }),
          el('th', { scope: 'col', text: 'TVL' }), el('th', { scope: 'col', text: '7d Δ' }),
          el('th', { scope: 'col', text: 'Market cap' }), el('th', { scope: 'col', text: 'mcap/TVL' }))),
        tbody))));
  }

  // ---------------------------------------------------------------- methodology

  function methodPanel() {
    var m = DATA.model, st = DATA.stats;
    return el('section', { class: 'panel method' },
      el('h2', { text: 'How the implied value is computed — model ' + DATA.model_version }),
      el('div', { class: 'formula' },
        'implied = round( TVL × ', el('b', { text: 'multiple' }), ' × ', el('b', { text: 'growth' }), ' × ', el('b', { text: 'maturity' }), ' )',
        el('br'),
        'multiple = shrink( category peer median, global peer median ' + st.global_median.toFixed(3) + 'x, peers / (peers + ' + m.shrink_prior + ') )',
        el('br'),
        'growth = 1 + clip(change_7d, ±' + m.growth_clip + '%) / 100 × ' + m.growth_weight + ' · maturity = ' + m.maturity_base + ' + ' + m.maturity_gain + ' × days / (days + ' + m.maturity_horizon + ')'),
      el('ul', null,
        el('li', { text: 'Peers: ' + st.peers + ' snapshot protocols with a token already trading (positive mcap, ticker or CoinGecko id), after the same exclusions candidates face. Their mcap/TVL ratios are clamped to ' + m.ratio_floor + '–' + m.ratio_cap + ' before any median is taken.' }),
        el('li', { text: 'Candidacy: no token recorded (mcap, gecko_id and symbol all null) and none of the visible exclusions — no bridge or staking categories, no versioned names, no wrapped/staked products, no exchange-prefixed names. Discovery rows add "parent relationship unverified": the record shows no token, which is not proof none exists.' }),
        el('li', { text: 'Growth adjusts ±' + m.growth_clip + '% at most and halves its weight; maturity rewards time tracked with no token, rising from ' + m.maturity_base + ' toward ' + (m.maturity_base + m.maturity_gain).toFixed(2) + '. Missing change or listing date takes multiplier 1 and is flagged in the detail view.' }),
        el('li', { text: 'The band beside each value reuses the same shrinkage on the peers\' 25th and 75th percentile ratios with every other input held fixed — a sensitivity band, not a confidence interval. The Conf. column grades the evidence behind a row: high needs 8+ category peers and no missing input; a thin category or missing figures reads low.' }),
        el('li', { text: 'No protocol name appears in the model: one function scores every row, which is how the radar surfaces launches a hand-kept list would miss.' })));
  }

  // ---------------------------------------------------------------- detail

  var dlg = el('dialog', { class: 'detail', 'aria-labelledby': 'd-title' });
  dlg.addEventListener('close', function () { state.sel = null; writeHash(); renderBoard(); });
  document.body.appendChild(dlg);

  function eqRow(label, value, cls) {
    return el('div', { class: 'row' + (cls ? ' ' + cls : '') }, el('span', { text: label }), el('b', { text: value }));
  }

  function openDetail(slug) {
    var r = DATA.rows.filter(function (x) { return x.slug === slug; })[0];
    if (!r) return;
    state.sel = slug;
    writeHash();
    dlg.textContent = '';
    dlg.appendChild(el('div', { class: 'd-head' },
      el('div', null,
        el('div', { class: 'kicker', text: 'rank ' + r.rank + ' of ' + DATA.stats.board + ' · ' + r.origin }),
        el('h2', { id: 'd-title', text: r.name }),
        el('p', { class: 'sub', text: catOf(r) + ' on ' + chainsOf(r) + (r.listed_at ? ' · tracked since ' + r.listed_at : ' · listing date unreported') })),
      el('button', { class: 'd-close', type: 'button', text: 'Close', onclick: function () { dlg.close(); } })));

    var why = el('section', { class: 'd-sec' }, el('h3', { text: 'Why this rank — the model on this row' }));
    var eq = el('div', { class: 'eq' },
      eqRow('TVL (snapshot)', fmtUsd(r.tvl_usd)),
      eqRow('Category peers (live tokens)', r.model.peers_in_category + ' in ' + catOf(r)),
      eqRow('Category median mcap/TVL', r.model.category_median === null ? 'none — shrunk to global' : r.model.category_median.toFixed(3) + 'x'),
      eqRow('Global peer median', DATA.stats.global_median.toFixed(3) + 'x'),
      eqRow('Applied multiple (shrunk)', fmtMult(r.model.multiple)),
      eqRow('7d TVL change → growth ×', (r.model.growth_pct === null ? 'missing → 1.000' : fmtPct(r.model.growth_pct) + ' → ' + r.model.growth_multiplier.toFixed(3))),
      eqRow('Days tracked → maturity ×', (r.age_days === null ? 'missing → 1.000' : fmtAge(r.age_days) + ' → ' + r.model.maturity_multiplier.toFixed(3))),
      eqRow('Implied value', fmtUsd(r.implied_value_usd), 'total'),
      eqRow('Estimate confidence', r.model.confidence + ' — ' + (r.model.confidence === 'high' ? 'deep peer sample, no missing inputs' : r.model.confidence === 'medium' ? 'some thin evidence or a missing input' : 'thin peer sample or missing inputs')));
    why.appendChild(eq);
    why.appendChild(el('div', { class: 'bandbox' },
      el('b', { text: fmtUsd(r.band_low_usd) + ' – ' + fmtUsd(r.band_high_usd) }),
      document.createTextNode(' sensitivity band: the same formula re-run with the peers\' p25 and p75 ratios (' + r.model.multiple_low.toFixed(3) + 'x – ' + r.model.multiple_high.toFixed(3) + 'x), all else fixed. Not a confidence interval.')));
    if (r.model.peers_in_category < 4) {
      why.appendChild(el('p', { class: 'caveat', text: 'Small peer sample for ' + catOf(r) + ' (' + r.model.peers_in_category + '): the multiple leans heavily on the global median by design.' }));
    }
    if (r.model.missing.length) {
      why.appendChild(el('p', { class: 'caveat' }, 'Missing inputs: ', r.model.missing.map(function (m) { return el('span', { class: 'flag', text: m + ' → ×1' }); })));
    }
    why.appendChild(el('p', { class: 'caveat', text: (r.origin === 'discovery' ? 'Discovery row: no token recorded; parent relationship unverified. ' : 'Watchlist row. ') + 'Recording no token is not proof none exists. The page re-derives this row as ' + fmtUsd(recomputed(r)) + (agrees(r) ? ' — matching board.json within printed precision.' : ' — check the data, it disagrees with the board.') }));
    dlg.appendChild(why);

    var plan = el('section', { class: 'd-sec' }, el('h3', { text: 'Farm plan — estimates, not verified facts' }));
    var ol = el('ol', { class: 'steps' });
    r.farm_steps.forEach(function (s) {
      var verify = /verify|stop condition|research/i.test(s.slice(0, 40));
      ol.appendChild(el('li', { class: verify ? 'verify' : '', text: s }));
    });
    plan.appendChild(ol);
    dlg.appendChild(plan);

    if (!dlg.open) dlg.showModal();
    else { /* refresh */ }
  }

  // ---------------------------------------------------------------- render

  function renderBoard() { if (state.tab === 'board') boardPanel(); }
  function renderAll() {
    app.textContent = '';
    app.appendChild(masthead());
    app.appendChild(lede());
    app.appendChild(controls());
    app.appendChild(el('div', { id: 'board-holder' }));
    if (state.tab === 'board') boardPanel(); else peersPanel();
    app.appendChild(methodPanel());
    if (state.sel) {
      var r = DATA.rows.filter(function (x) { return x.slug === state.sel; })[0];
      if (r) openDetail(r.slug); else state.sel = null;
    }
  }

  readHash();
  renderAll();
  app.setAttribute('aria-busy', 'false');
})();
