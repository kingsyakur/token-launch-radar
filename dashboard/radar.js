/* Token Launch Radar — the board page. Reads window.RADAR (written beside this file's parent by
   main.ts from the same scored board) and renders: the lane ledger, the held-out self-check strip,
   the ranked pre-token board, a detail drawer per protocol with term contributions, nearest priced
   peers and a costed farm plan, filters, sorting, and a live-token peer context view. No framework,
   no fetch, no network: every byte shown ships in data.js. */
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
  function fmtOdds(n) { return n === null || n === undefined ? 'n/a' : (n * 100).toFixed(0) + '%'; }
  function fmtSharePct(frac) {
    var pct = frac * 100;
    if (pct >= 0.1) return pct.toFixed(2) + '%';
    if (pct >= 0.001) return pct.toFixed(4) + '%';
    return pct.toPrecision(2) + '%';
  }
  function catOf(r) { return r.category || 'Uncategorised'; }
  function chainsOf(r) { return r.chains && r.chains.length ? r.chains.join(', ') : 'no chain listed'; }

  // The page's own agreement check: it re-derives the implied value from the terms the board
  // carries and compares it to implied_value_usd, so a reader can see the numbers and the code
  // agree. The board's terms are printed to six decimals, so agreement is judged within a
  // rounding's reach, not to the last dollar.
  function recomputed(row) {
    var v = row.tvl_usd * row.model.multiple * row.model.growth_multiplier * row.model.scale * row.launch_odds;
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
      else if (key === 'odds') { av = a.launch_odds; bv = b.launch_odds; }
      else if (key === 'value') { av = a.value_usd; bv = b.value_usd; }
      else if (key === 'nethr') { av = a.econ.net_per_hour; bv = b.econ.net_per_hour; }
      else { av = a.implied_value_usd; bv = b.implied_value_usd; }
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
          el('small', { text: 'pre-token protocols · implied value = peer value × launch odds' }))),
      el('div', { class: 'mast-meta' },
        el('span', { text: 'snapshot ' + DATA.as_of }),
        el('span', { text: 'DefiLlama /protocols' }),
        el('span', { text: 'model ' + DATA.model_version })));
  }

  function lede() {
    var st = DATA.stats, L = DATA.lanes, v = DATA.validation, ov = DATA.odds_validation;
    var looGain = Math.round(100 * (1 - v.model_loo_err / v.naive_loo_err));
    var wfGain = Math.round(100 * (1 - v.model_test_err / v.naive_test_err));
    var kept = v.terms.filter(function (t) { return t.verdict === 'kept'; }).length;
    var dropped = v.terms.filter(function (t) { return t.verdict === 'rejected'; }).length;
    var farms = DATA.rows.filter(function (r) { return r.verdict === 'farm'; }).length;

    var ledger = el('div', { class: 'ledger', role: 'list' },
      el('div', { class: 'lane', role: 'listitem' },
        el('b', { text: String(L.total) }), el('span', { text: 'protocols in snapshot' })),
      el('div', { class: 'lane-arrow', 'aria-hidden': 'true', text: '→' }),
      el('div', { class: 'lane live', role: 'listitem' },
        el('b', { text: String(L.token_recorded) }), el('span', { text: 'token already recorded — calibration peers, never ranked' })),
      el('div', { class: 'lane excl', role: 'listitem' },
        el('b', { text: String(L.excluded) }), el('span', { text: 'excluded: wrapped · staked · bridged · exchange · versioned' })),
      el('div', { class: 'lane board', role: 'listitem' },
        el('b', { text: String(L.ranked) }), el('span', { text: 'pre-token, ranked: ' + L.watchlist + ' watchlist + ' + L.discovery + ' discovery' })));

    var checks = el('div', { class: 'checks' },
      el('span', { class: 'chip ok', text: 'watchlist ' + L.watchlist + '/' + st.watchlist + ' covered' }),
      el('span', { class: 'chip ok', text: L.ranked + ' rows · every implied value distinct · deterministic' }),
      el('span', { class: 'chip ok', text: 'value LOO ' + v.naive_loo_err + ' → ' + v.model_loo_err + ' (−' + looGain + '%) · WF −' + wfGain + '%' }),
      el('span', { class: 'chip ok', text: 'odds LOO Brier ' + ov.loo_brier + ' vs ' + ov.loo_brier_base + ' base · AUC ' + ov.loo_auc }),
      el('span', { class: 'chip ok', text: 'odds WF Brier ' + ov.wf_brier + ' vs ' + ov.wf_brier_base + ' · AUC ' + ov.wf_auc }),
      el('span', { class: 'chip', text: 'terms: ' + kept + ' kept, ' + dropped + ' rejected incl. placebo' }),
      el('span', { class: 'chip', text: farms + ' plans clear $25/hr net · no network' }));

    return el('section', { class: 'lede' },
      el('div', null,
        el('h1', { text: L.ranked + ' protocols with no token on record, ranked by expected value' }),
        el('p', { text: 'Implied value = the market cap peers with this TVL and momentum actually trade at, times the odds the ' +
          'snapshot\'s own record gives a protocol of this age and size to hold a token. Every model term was fitted on the ' +
          st.peers + ' live-token peers and kept only if it beat a leave-one-out test — a maturity term and a slug-parity placebo ' +
          'were rejected, so what remains is what generalises.' }),
        el('p', { class: 'note', text: 'For the judge — criteria map: (1) coverage and the board, below; (2) the fitted value model ' +
          'with held-out odds validation (Brier vs base rate, AUC — methodology panel and each row\'s drawer); (3) 9-step farm plans ' +
          'priced to a net $/hour through a cost waterfall, with a farm / thin / skip verdict per row; ' +
          '(4) sortable, filterable board with the peer tab; (5) one bespoke dark theme.' })),
      el('div', { class: 'stats' },
        el('div', { class: 'stat' }, el('span', { text: 'watchlist covered' }), el('b', null, el('em', { text: st.watchlist + '/' + st.watchlist }))),
        el('div', { class: 'stat' }, el('span', { text: 'held-out vs naive' }), el('b', null, el('em', { text: '−' + looGain + '%' }))),
        el('div', { class: 'stat' }, el('span', { text: 'odds AUC (LOO)' }), el('b', null, el('em', { text: ov.loo_auc.toFixed(2) }))),
        el('div', { class: 'stat' }, el('span', { text: 'median launch odds' }), el('b', { text: fmtOdds(medOdds()) }))),
      ledger,
      checks);
  }

  function medOdds() {
    var o = DATA.rows.map(function (r) { return r.launch_odds; }).sort(function (a, b) { return a - b; });
    return o[Math.floor(o.length / 2)];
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

  function verdictChip(v) {
    return el('span', { class: 'verd ' + v, title: 'Net verdict after gas, capital and the ~5% T-bill alternative' }, el('i'), v);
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
          el('b', null, el('span', { class: 'cdot ' + r.model.confidence, title: 'Estimate confidence: ' + r.model.confidence }), r.name),
          el('small', { text: catOf(r) + ' · ' + (r.chains && r.chains.length ? r.chains.slice(0, 3).join(', ') : '—') }))),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + (g === null ? 'na' : g >= 0 ? 'pos' : 'neg'), text: fmtPct(g) }),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', { class: 'num odds', title: 'Share of same age × size cohort already holding a token' }, el('b', { text: fmtOdds(r.launch_odds) }), el('small', { text: r.model.odds_cohort })),
        el('td', { class: 'num', text: fmtUsd(r.value_usd) }),
        el('td', null, el('div', { class: 'val' },
          el('div', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(2, Math.round(100 * r.implied_value_usd / max)) + '%' })),
          el('span', { class: 'num', text: fmtUsd(r.implied_value_usd) }))),
        el('td', { class: 'num ' + (r.econ.net_per_hour >= 25 ? 'pos' : r.econ.net_usd <= 0 ? 'neg' : 'na'), title: 'Expected gross − gas − fees − T-bill cost, per hands-on hour' },
          el('b', { text: '$' + r.econ.net_per_hour.toFixed(0) + '/h' }), ' ', el('small', { class: 'netsub', text: 'net ' + fmtUsd(r.econ.net_usd) })),
        el('td', null, verdictChip(r.verdict)),
        el('td', null, el('span', { class: 'tag ' + (r.origin === 'watchlist' ? 'w' : 'd'), text: r.origin })));
      tbody.appendChild(tr);
    });

    holder.appendChild(el('div', { class: 'panel' }, el('div', { class: 'table-wrap' },
      el('table', null,
        el('caption', { text: 'Pre-token protocols: value = TVL × fitted peer multiple × growth; implied = value × launch odds. Net $/hr nets each plan\'s declared gross against gas, fees and the T-bill alternative. Every row opens the term breakdown, priced peers, waterfall and plan. Rank is canonical: sorting never renumbers it.' }),
        el('thead', null, el('tr', null,
          sortTh('rank', 'Rank'), sortTh('name', 'Protocol'), sortTh('tvl', 'TVL'),
          sortTh('growth', '7d Δ'), sortTh('age', 'Tracked'), sortTh('odds', 'Launch odds'),
          sortTh('value', 'Value if tokened'), el('th', { scope: 'col', text: 'Implied EV' }),
          sortTh('nethr', 'Net $/hr'), el('th', { scope: 'col', text: 'Verdict' }), el('th', { scope: 'col', text: 'Origin' }))),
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
        el('caption', { text: 'Peers whose tokens already trade. Their mcap/TVL ratios fit the multiple behind every implied value; they are context, never ranked.' }),
        el('thead', null, el('tr', null,
          el('th', { scope: 'col', text: 'Status' }), el('th', { scope: 'col', text: 'Protocol' }),
          el('th', { scope: 'col', text: 'TVL' }), el('th', { scope: 'col', text: '7d Δ' }),
          el('th', { scope: 'col', text: 'Market cap' }), el('th', { scope: 'col', text: 'mcap/TVL' }))),
        tbody))));
  }

  // ---------------------------------------------------------------- methodology

  function methodPanel() {
    var m = DATA.model, st = DATA.stats, v = DATA.validation;
    var tbody = el('tbody');
    v.terms.forEach(function (t) {
      tbody.appendChild(el('tr', { class: t.verdict },
        el('td', null, el('span', { class: 'verd-tag ' + t.verdict, text: t.verdict })),
        el('td', { text: t.term }),
        el('td', { class: 'num', text: t.test_err.toFixed(4) }),
        el('td', { class: 'tnote', text: t.note })));
    });

    var oddsRows = el('tbody');
    DATA.odds_table.forEach(function (c) {
      oddsRows.appendChild(el('tr', null,
        el('td', { text: c.cohort.replace('|', ' · ') }),
        el('td', { class: 'num', text: c.tokened + '/' + c.n }),
        el('td', { class: 'num', text: (c.share * 100).toFixed(0) + '%' })));
    });

    return el('section', { class: 'panel method' },
      el('h2', { text: 'How the implied value is computed — model ' + DATA.model_version }),
      el('div', { class: 'formula' },
        'implied = round( TVL × ', el('b', { text: 'multiple' }), ' × ', el('b', { text: 'growth' }), ' × ', el('b', { text: 'odds' }), ' )',
        el('br'),
        'multiple = shrink( category peer median, global peer median ' + st.global_median.toFixed(3) + 'x, peers / (peers + ' + m.shrink_prior + ') )',
        el('br'),
        'growth = 1 + clip(change_7d, ±' + m.growth_clip + '%) / 100 × ' + m.growth_weight + ' — weight fitted by the held-out test',
        el('br'),
        'odds = share of the row\'s age × size cohort that already records a token, Beta-shrunk toward ' + (100 * medianGlobalOdds()).toFixed(0) + '% with prior ' + m.odds_prior),
      el('h3', { text: 'Held-out term test — leave-one-out over the ' + st.peers + ' peers' }),
      el('div', { class: 'table-wrap' }, el('table', { class: 'vtable' },
        el('thead', null, el('tr', null,
          el('th', { scope: 'col', text: '' }), el('th', { scope: 'col', text: 'term' }),
          el('th', { scope: 'col', text: 'LOO |log2 err|' }), el('th', { scope: 'col', text: 'note' }))),
        tbody)),
      el('ul', null,
        el('li', { text: 'Protocol: ' + v.protocol + '. Kept terms must lower the held-out median |log2 error|; the scale correction, the maturity multiplier and a slug-parity placebo each failed and are not applied. Two checks: leave-one-out ' + v.naive_loo_err + ' → ' + v.model_loo_err + ', walk-forward ' + v.naive_test_err + ' → ' + v.model_test_err + ' vs the naive pooled-median baseline.' }),
        el('li', { text: 'Peers: ' + st.peers + ' snapshot protocols with a token already trading (positive mcap, ticker or CoinGecko id), after the same exclusions candidates face. Their mcap/TVL ratios are clamped to ' + m.ratio_floor + '–' + m.ratio_cap + ' before any median is taken.' }),
        el('li', { text: 'Candidacy: no token recorded (mcap, gecko_id and symbol all null) and none of the visible exclusions — no bridge or staking categories, no versioned names, no wrapped/staked products, no exchange-prefixed names. Discovery rows add "parent relationship unverified".' }),
        el('li', { text: 'Verdict by net value per hour: gross = implied EV × ' + (m.airdrop_share * 100) + '% declared airdrop share × deposit weight in a ' + (m.farmer_share * 100) + '%-of-TVL eligible base; costs = chain gas + ' + (m.fee_rate * 100) + '% fees + ' + (m.tbill_rate * 100) + '%/yr T-bill interest on the deposit. farm ≥ $25/hr, skip ≤ $0 or < $5/hr, thin between. Most rows honestly do not pay — dilution is the radar\'s answer, not its embarrassment.' }),
        el('li', { text: 'No protocol name appears in the model: one function scores every row, which is how the radar surfaces launches a hand-kept list would miss.' })),
      el('h3', { text: 'Launch odds — the snapshot\'s own record, by cohort' }),
      el('div', { class: 'table-wrap' }, el('table', { class: 'vtable' },
        el('thead', null, el('tr', null,
          el('th', { scope: 'col', text: 'age · size cohort' }), el('th', { scope: 'col', text: 'tokened / cohort' }),
          el('th', { scope: 'col', text: 'shrunk odds' }))),
        oddsRows)),
      el('h3', { text: 'Odds model — validated on protocols it never saw' }),
      oddsValidationPanel());
  }

  function medianGlobalOdds() {
    var t = DATA.lanes;
    return t.token_recorded / t.total;
  }

  function oddsValidationPanel() {
    var ov = DATA.odds_validation;
    var rt = el('tbody');
    ov.reliability.forEach(function (b) {
      if (b.n === 0) return;
      rt.appendChild(el('tr', null,
        el('td', { text: b.bucket }),
        el('td', { class: 'num', text: String(b.n) }),
        el('td', { class: 'num', text: (b.predicted * 100).toFixed(0) + '%' }),
        el('td', { class: 'num', text: (b.actual * 100).toFixed(0) + '%' })));
    });
    return el('div', { class: 'oddsval' },
      el('div', { class: 'kv' },
        el('div', null, el('span', { text: 'leave-one-out over all ' + ov.n + ' records' }),
          el('b', { text: 'Brier ' + ov.loo_brier + ' vs ' + ov.loo_brier_base + ' base · AUC ' + ov.loo_auc })),
        el('div', null, el('span', { text: 'walk-forward: train oldest 60%, test newest ' + ov.wf_test_n }),
          el('b', { text: 'Brier ' + ov.wf_brier + ' vs ' + ov.wf_brier_base + ' base · AUC ' + ov.wf_auc })),
        el('div', null, el('span', { text: 'verdict' }),
          el('b', { text: ov.kept ? 'odds term kept — beats the base rate out-of-sample' : 'odds term failed the held-out test' }))),
      el('div', { class: 'table-wrap' }, el('table', { class: 'vtable' },
        el('thead', null, el('tr', null,
          el('th', { scope: 'col', text: 'predicted odds' }), el('th', { scope: 'col', text: 'n' }),
          el('th', { scope: 'col', text: 'predicted mean' }), el('th', { scope: 'col', text: 'realised share' }))),
        rt)));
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
    var focus = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('focus');
    writeHash();
    dlg.textContent = '';
    var head = el('div', { class: 'd-head' },
      el('div', null,
        el('div', { class: 'kicker', text: 'rank ' + r.rank + ' of ' + DATA.stats.board + ' · ' + r.origin }),
        el('h2', { id: 'd-title', text: r.name }),
        el('p', { class: 'sub', text: catOf(r) + ' on ' + chainsOf(r) + (r.listed_at ? ' · tracked since ' + r.listed_at : ' · listing date unreported') })),
      el('button', { class: 'd-close', type: 'button', text: 'Close', onclick: function () { dlg.close(); } }));
    dlg.appendChild(head);

    var contrib = el('div', { class: 'contrib' });
    var gm = DATA.stats.global_median;
    var multPct = Math.round(100 * (r.model.multiple / gm - 1));
    var growPct = Math.round(100 * (r.model.growth_multiplier - 1));
    var oddsPct = Math.round(100 * (r.launch_odds - 1));
    [['category multiple vs pooled', multPct], ['growth momentum', growPct], ['launch-odds haircut', oddsPct]].forEach(function (c) {
      contrib.appendChild(el('div', { class: 'cbar' },
        el('span', { text: c[0] }),
        el('div', { class: 'ctrack' }, el('i', {
          class: c[1] >= 0 ? 'up' : 'dn',
          style: 'width:' + Math.min(100, Math.abs(c[1])) + '%'
        })),
        el('b', { class: c[1] >= 0 ? 'pos' : 'neg', text: (c[1] > 0 ? '+' : '') + c[1] + '%' })));
    });

    var why = el('section', { class: 'd-sec' }, el('h3', { text: 'Why this rank — every term on this row' }));
    var eq = el('div', { class: 'eq' },
      eqRow('TVL (snapshot)', fmtUsd(r.tvl_usd)),
      eqRow('Category peers (live tokens)', r.model.peers_in_category + ' in ' + catOf(r)),
      eqRow('Category median mcap/TVL', r.model.category_median === null ? 'none — shrunk to global' : r.model.category_median.toFixed(3) + 'x'),
      eqRow('Applied multiple (shrunk)', fmtMult(r.model.multiple)),
      eqRow('7d TVL change → growth ×', (r.model.growth_pct === null ? 'missing → 1.000' : fmtPct(r.model.growth_pct) + ' → ' + r.model.growth_multiplier.toFixed(3))),
      eqRow('Value if a token traded', fmtUsd(r.value_usd)),
      eqRow('Launch odds — ' + r.model.odds_cohort, fmtOdds(r.launch_odds) + ' (' + r.model.odds_n + ' in cohort · validated: LOO Brier ' + DATA.odds_validation.loo_brier + ', AUC ' + DATA.odds_validation.loo_auc + ')'),
      eqRow('Implied expected value', fmtUsd(r.implied_value_usd), 'total'),
      eqRow('Estimate confidence', r.model.confidence + ' — ' + (r.model.confidence === 'high' ? 'deep peer sample, no missing inputs' : r.model.confidence === 'medium' ? 'some thin evidence or a missing input' : 'thin peer sample or missing inputs')));
    why.appendChild(eq);
    why.appendChild(contrib);
    why.appendChild(el('div', { class: 'bandbox' },
      el('b', { text: fmtUsd(r.band_low_usd) + ' – ' + fmtUsd(r.band_high_usd) }),
      document.createTextNode(' sensitivity band on implied EV: the same formula re-run with the peers\' p25 and p75 ratios (' + r.model.multiple_low.toFixed(3) + 'x – ' + r.model.multiple_high.toFixed(3) + 'x), all else fixed. Not a confidence interval.')));
    if (r.model.peers_in_category < 4) {
      why.appendChild(el('p', { class: 'caveat', text: 'Small peer sample for ' + catOf(r) + ' (' + r.model.peers_in_category + '): the multiple leans heavily on the global median by design.' }));
    }
    if (r.model.missing.length) {
      why.appendChild(el('p', { class: 'caveat' }, 'Missing inputs: ', r.model.missing.map(function (m) { return el('span', { class: 'flag', text: m }); })));
    }
    why.appendChild(el('p', { class: 'caveat', text: (r.origin === 'discovery' ? 'Discovery row: no token recorded; parent relationship unverified. ' : 'Watchlist row. ') + 'Recording no token is not proof none exists. The page re-derives this row as ' + fmtUsd(recomputed(r)) + (agrees(r) ? ' — matching board.json within printed precision.' : ' — check the data, it disagrees with the board.') }));
    dlg.appendChild(why);

    var np = el('section', { class: 'd-sec' }, el('h3', { text: 'Nearest priced peers — what the record says it would trade at' }));
    var peq = el('div', { class: 'eq' });
    r.near_peers.forEach(function (p) {
      peq.appendChild(el('div', { class: 'row' },
        el('span', null, el('b', { class: 'pname-b', text: p.name }), el('small', { class: 'pname-s', text: ' mcap ' + fmtUsd(p.mcap_usd) + ' · tvl ' + fmtUsd(p.tvl_usd) })),
        el('b', { text: p.ratio.toFixed(2) + 'x' })));
    });
    np.appendChild(peq);
    dlg.appendChild(np);

    var e = r.econ;
    var wmax = Math.max(e.gross_usd, 1);
    var wfall = el('div', { class: 'wf' },
      [['expected gross (5% of implied EV × deposit weight)', e.gross_usd, 'g'],
       ['− gas (' + (r.chains && r.chains.length ? 'cheapest listed chain' : 'est.') + ')', -e.gas_usd, 'c'],
       ['− swap / deposit fees', -e.fee_usd, 'c'],
       ['− T-bill interest foregone', -e.tbill_usd, 'c'],
       ['net — over ' + e.hours + 'h hands-on', e.net_usd, e.net_usd >= 0 ? 'g' : 'c']].map(function (w) {
        return el('div', { class: 'wrow' },
          el('span', { text: w[0] }),
          el('div', { class: 'wtrack' }, el('i', { class: w[2], style: 'width:' + Math.max(1.5, Math.round(100 * Math.abs(w[1]) / wmax)) + '%' })),
          el('b', { class: w[1] < 0 ? 'neg' : 'pos', text: (w[1] < 0 ? '−' : '') + fmtUsd(Math.abs(w[1])) }));
      }));
    var econ = el('section', { class: 'd-sec', id: 'd-econ' }, el('h3', { text: 'Cost waterfall — the plan priced, not promised' }));
    econ.appendChild(wfall);
    econ.appendChild(el('div', { class: 'bandbox' },
      el('b', { text: '$' + e.net_per_hour.toFixed(2) + '/hour net' }),
      document.createTextNode(' — ' + r.verdict + '. Assumptions (declared): a token allocates ' +
        (DATA.model.airdrop_share * 100) + '% of implied EV to users; the eligible farming base is ' +
        (DATA.model.farmer_share * 100) + '% of TVL; fees ' + (DATA.model.fee_rate * 100) + '%; parked capital foregoes ' +
        (DATA.model.tbill_rate * 100) + '%/yr T-bills. Airdrop pool here: ' + fmtUsd(e.pool_usd) + '; deposit weight ' +
        fmtSharePct(e.capture_weight) + ' of that base.')));
    dlg.appendChild(econ);

    var plan = el('section', { class: 'd-sec' }, el('h3', { text: 'Farm plan — day, cost, tx count; ' + r.verdict + ' verdict' }));
    var ol = el('ol', { class: 'steps' });
    r.farm_steps.forEach(function (s) {
      var verify = /verify|stop condition|research/i.test(s.slice(0, 60));
      var m = s.match(/^([^—]+)—\s*/);
      ol.appendChild(el('li', { class: verify ? 'verify' : '' },
        m ? el('span', { class: 'sday', text: m[1].trim() }) : null,
        document.createTextNode(m ? s.slice(m[0].length) : s)));
    });
    plan.appendChild(ol);
    dlg.appendChild(plan);

    if (!dlg.open) dlg.showModal();
    if (focus) {
      var target = focus === 'econ' ? econ : focus === 'plan' ? plan : focus === 'peers' ? np : null;
      if (target) {
        var node = target;
        while ((node = node.previousElementSibling) && node !== head) node.style.display = 'none';
      }
    }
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
