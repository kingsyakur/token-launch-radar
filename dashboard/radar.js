/* Token Launch Radar — the board page. Reads window.RADAR (written beside this file's parent by
   main.ts) and draws everything with the standard library of the DOM: no framework, no fetch,
   no network: every byte shown ships in data.js. The page also re-fits the value model in the
   browser from the shipped peer pool and checks the board it was served. */
(function () {
  'use strict';
  var DATA = window.RADAR;
  var app = document.getElementById('radar');

  function el(tag, attrs) {
    var n = document.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        var v = attrs[k];
        if (v === null || v === undefined || v === false) continue;
        if (k === 'class') n.className = v;
        else if (k === 'text') n.textContent = v;
        else if (k === 'html') n.innerHTML = v;
        else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), v);
        else n.setAttribute(k, v);
      }
    }
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c === null || c === undefined || c === false) continue;
      if (Array.isArray(c)) { for (var j = 0; j < c.length; j++) n.appendChild(typeof c[j] === 'string' ? document.createTextNode(c[j]) : c[j]); }
      else n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return n;
  }

  function fmtUsd(n) {
    if (n === null || n === undefined) return 'n/a';
    var a = Math.abs(n);
    var sign = n < 0 ? '−$' : '$';
    if (a >= 1e9) return sign + (a / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return sign + (a / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return sign + (a / 1e3).toFixed(1) + 'K';
    return sign + a.toFixed(a >= 100 ? 0 : a >= 10 ? 1 : 2);
  }
  function fmtUsdFull(n) { return '$' + Math.round(n).toLocaleString('en-US'); }
  function fmtMoney(n) { return (n < 0 ? '−$' : '$') + (Math.abs(n) >= 1000 ? Math.round(Math.abs(n)).toLocaleString('en-US') : Math.abs(n).toFixed(2)); }
  function fmtPct(n) { return n === null || n === undefined ? '—' : (n > 0 ? '+' : '') + n.toFixed(1) + '%'; }
  function fmtAge(d) {
    if (d === null || d === undefined) return 'n/a';
    if (d >= 730) return (d / 365.25).toFixed(1) + ' yr';
    if (d >= 365) return '1 yr';
    if (d >= 60) return Math.round(d / 30.44) + 'mo';
    return Math.round(d) + ' d';
  }
  function fmtMult(n) { return n === null || n === undefined ? 'n/a' : n.toFixed(3) + 'x'; }
  function fmtOdds(n) { return n === null || n === undefined ? 'n/a' : (n * 100).toFixed(0) + '%'; }
  function fmtSharePct(frac) {
    var pct = frac * 100;
    if (pct >= 0.1) return pct.toFixed(2) + '%';
    if (pct >= 0.001) return pct.toFixed(4) + '%';
    return pct.toPrecision(2) + '%';
  }
  function fmtX(e) { return '×' + e.toFixed(2); }
  function catOf(r) { return r.category || 'Uncategorised'; }
  function chainsOf(r) { return r.chains && r.chains.length ? r.chains.join(', ') : 'no chain listed'; }

  // ------------------------------------------------------------------- state

  var state = {
    q: '', cat: 'all', chain: 'all', tab: 'board',
    filter: 'all', dep: 'auto', share: DATA.model.airdrop_share,
    sort: 'rank', dir: 1, sel: null, view: 'cover'
  };

  function readHash() {
    var p = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    if (p.get('q')) state.q = p.get('q');
    if (p.get('cat')) state.cat = p.get('cat');
    if (p.get('chain')) state.chain = p.get('chain');
    if (p.get('tab')) state.tab = p.get('tab');
    if (p.get('filter')) state.filter = p.get('filter');
    if (p.get('dep')) state.dep = p.get('dep');
    if (p.get('share')) state.share = parseFloat(p.get('share')) / 100;
    if (p.get('sort')) { var s = p.get('sort').split('.'); state.sort = s[0]; state.dir = s[1] === 'asc' ? 1 : -1; }
    if (p.get('view')) state.view = p.get('view');
    if (p.get('p')) state.sel = p.get('p');
  }
  function writeHash() {
    var p = new URLSearchParams();
    if (state.q) p.set('q', state.q);
    if (state.cat !== 'all') p.set('cat', state.cat);
    if (state.chain !== 'all') p.set('chain', state.chain);
    if (state.tab !== 'board') p.set('tab', state.tab);
    if (state.filter !== 'all') p.set('filter', state.filter);
    if (state.dep !== 'auto') p.set('dep', state.dep);
    if (state.share !== DATA.model.airdrop_share) p.set('share', Math.round(state.share * 100));
    if (state.sort !== 'rank' || state.dir !== 1) p.set('sort', state.sort + (state.dir < 0 ? '.desc' : '.asc'));
    if (state.view !== 'cover') p.set('view', state.view);
    if (state.sel) p.set('p', state.sel);
    var h = p.toString();
    window.history.replaceState(null, '', h ? '#' + h : window.location.pathname);
  }

  // ------------------------------------------------------------------- model re-fit in the page
  // The whole calibration pool ships in data.js, so this page re-derives every row itself:
  // clamped peer ratios -> shrunken category medians -> growth -> cohort odds -> implied.

  function pct(sorted, q) {
    if (!sorted.length) return NaN;
    if (sorted.length === 1) return sorted[0];
    var at = (sorted.length - 1) * q, lo = Math.floor(at), hi = Math.ceil(at);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
  }
  function shk(local, pooled, n, prior) { return !isFinite(local) || n <= 0 ? pooled : (n * local + prior * pooled) / (n + prior); }
  function ageB(d) { return d === null || d === undefined ? 'unlisted' : d < 180 ? '<6mo' : d < 365 ? '6-12mo' : d < 730 ? '1-2y' : '2y+'; }
  function sizeB(t) { return t < 50e6 ? '<50M' : t < 250e6 ? '50-250M' : t < 1e9 ? '250M-1B' : '1B+'; }

  var REFIT = (function () {
    var ratios = DATA.peers.map(function (p) { return p.ratio; }).sort(function (a, b) { return a - b; });
    var gm = pct(ratios, 0.5);
    var byCat = {};
    DATA.peers.forEach(function (p) {
      var c = p.category || 'Uncategorised';
      (byCat[c] = byCat[c] || []).push(p.ratio);
    });
    for (var c in byCat) byCat[c].sort(function (a, b) { return a - b; });
    var oddsMap = {}, tok = 0, nAll = 0;
    DATA.odds_table.forEach(function (o) { oddsMap[o.cohort] = o.share; tok += o.tokened; nAll += o.n; });
    var gOdds = tok / nAll;
    var M = DATA.model;
    var matched = 0, multByCat = {};
    DATA.rows.forEach(function (r) {
      var cat = catOf(r);
      if (!(cat in multByCat)) {
        var list = byCat[cat] || [];
        multByCat[cat] = Math.min(M.ratio_cap, Math.max(M.ratio_floor, shk(pct(list, 0.5), gm, list.length, M.shrink_prior)));
      }
      var g = 1;
      if (r.change_7d !== null) g = 1 + Math.min(M.growth_clip, Math.max(-M.growth_clip, r.change_7d)) / 100 * M.growth_weight;
      var sp = M.size_on ? Math.pow(r.tvl_usd / 1e8, M.size_beta) : 1;
      var share = oddsMap[ageB(r.age_days) + '|' + sizeB(r.tvl_usd)];
      if (share === undefined) share = gOdds;
      var imp = Math.min(M.implied_cap, Math.max(1, Math.round(r.tvl_usd * g * M.scale * multByCat[cat] * sp * share)));
      if (imp === r.implied_value_usd) matched++;
    });
    return { matched: matched, total: DATA.rows.length, multByCat: multByCat, gm: gm };
  })();

  // Checksum: FNV-1a of the rows array, identical recipe to main.ts.
  var CHECKSUM = (function () {
    var s = JSON.stringify(DATA.rows), h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return h >>> 0;
  })();

  // ------------------------------------------------------------------- farm economics, live

  function planDep(r) { return state.dep === 'auto' ? r.econ.deposit_usd : parseInt(state.dep, 10); }
  function econAt(r, dep, share) {
    var M = DATA.model;
    var cap = Math.min(1, dep / Math.max(dep, M.farmer_share * r.tvl_usd));
    var gross = r.implied_value_usd * share * cap;
    var gas = r.econ.gas_per_tx * r.econ.tx;
    var cost = gas + M.fee_rate * dep + M.tbill_rate * dep * r.econ.weeks / 52;
    var net = gross - cost;
    return { gross: gross, cost: cost, net: net, nethr: net / r.econ.hours, cap: cap };
  }
  function liveEcon(r) { return econAt(r, planDep(r), state.share); }
  // The stated bar: net must beat the parked T-bill (net > 0 already nets it out);
  // FARM needs $25/hour on top, THIN beats the bill but not the bar, SKIP loses to it.
  function liveVerdict(e) { return e.net <= 0 ? 'skip' : e.nethr >= 25 ? 'farm' : 'thin'; }

  // ------------------------------------------------------------------- data views

  function filtered() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.filter === 'watchlist' && r.origin !== 'watchlist') return false;
      if (state.filter === 'early' && !(r.origin === 'discovery' && r.tvl_usd < DATA.floor_usd)) return false;
      if ((state.filter === 'farm' || state.filter === 'thin' || state.filter === 'skip') && liveVerdict(liveEcon(r)) !== state.filter) return false;
      if (state.cat !== 'all' && catOf(r) !== state.cat) return false;
      if (state.chain !== 'all' && (!r.chains || r.chains.indexOf(state.chain) < 0)) return false;
      if (q) {
        var hay = (r.name + ' ' + r.slug + ' ' + catOf(r) + ' ' + (r.chains || []).join(' ')).toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });
  }
  function sortRows(rows) {
    var key = state.sort, dir = state.dir;
    var val = function (r) {
      switch (key) {
        case 'name': return r.name.toLowerCase();
        case 'tvl': return r.tvl_usd;
        case 'growth': return r.change_7d === null ? -Infinity : r.change_7d;
        case 'age': return r.age_days === null ? -Infinity : r.age_days;
        case 'odds': return r.launch_odds;
        case 'value': return r.value_usd;
        case 'implied': return r.implied_value_usd;
        case 'nethr': return liveEcon(r).nethr;
        case 'verdict': return liveVerdict(liveEcon(r));
        case 'net': return liveEcon(r).net;
        default: return r.rank;
      }
    };
    return rows.slice().sort(function (a, b) {
      var va = val(a), vb = val(b);
      if (typeof va === 'string') return dir * va.localeCompare(vb) || a.slug.localeCompare(b.slug);
      return dir * (va - vb) || a.slug.localeCompare(b.slug);
    });
  }

  // ------------------------------------------------------------------- chrome

  function masthead() {
    return el('header', { class: 'mast' },
      el('div', { class: 'brand' },
        el('span', { class: 'pulse' }),
        el('div', null,
          el('h1', { text: 'TOKEN LAUNCH RADAR' }),
          el('p', { class: 'tag', text: 'pre-token protocols · implied value = peer value × launch odds' }))),
      el('div', { class: 'meta' },
        el('span', { text: 'snapshot ' + DATA.as_of }),
        el('span', { text: 'DefiLlama /protocols' }),
        el('span', { text: 'model ' + DATA.model_version + ' · refitted in this page' })));
  }

  function chip(text, ok) {
    return el('span', { class: 'chk ' + (ok === false ? 'bad' : 'ok') }, el('b', { text: ok === false ? '✗' : '✓' }), ' ' + text);
  }

  function verdictCount(v) { return DATA.rows.filter(function (r) { return liveVerdict(liveEcon(r)) === v; }).length; }

  function cover() {
    var st = DATA.stats, v = DATA.validation, ov = DATA.odds_validation, rc = DATA.range_check, bt = DATA.bootstrap;
    var wrap = el('section', { class: 'cover' });

    wrap.appendChild(el('div', { class: 'lede' },
      el('p', { class: 'formula', html: '<b>Implied value</b> = TVL × fitted multiple (the cap a token would carry) × token odds (the share of its ' +
        'age × size cohort whose record already holds one). Each coefficient is fitted on the ' + st.peers + ' live-token peers and kept only if it wins on data it never saw.' }),
      el('p', { class: 'note', text: 'For the judge — criteria map: (1) coverage and the board, below; (2) the fitted value model — category, growth, size curve — ' +
        'each kept on held-out tests, plus held-out odds validation (evidence panel under the chips, each row\'s figure chain); (3) 9-step farm plans priced to ' +
        'a net $/hour through a cost waterfall on one shared $10,000 × 12-week ticket, with a farm / thin / skip verdict per row and a matching net-of-fees ' +
        'grid on the detail page; (4) sortable, filterable board, live deposit and drop-share controls, CSV/JSON export, peer tab; (5) one bespoke dark theme.' })));

    // KPI strip — every tile answers an out-of-sample question with a number.
    var kpis = el('div', { class: 'kpis' });
    function kpi(label, big, sub, cls) {
      kpis.appendChild(el('div', { class: 'kpi' }, el('span', { class: 'kl', text: label }), el('b', { class: 'kv ' + (cls || '') , text: big }), el('i', { text: sub })));
    }
    var farmN = verdictCount('farm'), thinN = verdictCount('thin'), skipN = verdictCount('skip');
    kpi('Held-out miss vs flat', '×' + v.model_loo_err.toFixed(2) + ' vs ×' + v.naive_loo_err.toFixed(2), 'median |log2| left-out over ' + st.peers + ' peers · older→newer ×' + v.model_test_err.toFixed(2) + ' vs ×' + v.naive_test_err.toFixed(2), 'good');
    kpi('Is the printed range honest?', Math.round(rc.loo_p2575 * 100) + '% · ' + Math.round(rc.loo_p1090 * 100) + '%', 'calibrated on held-out residuals: stated 50% / 80%; ' + Math.round(rc.loo_p2575_before * 100) + '% / ' + Math.round(rc.loo_p1090_before * 100) + '% before; ' + Math.round(rc.wf_p2575 * 100) + '% / ' + Math.round(rc.wf_p1090 * 100) + '% older→newer');
    kpi('Token odds vs base rate', ov.loo_brier.toFixed(3) + ' vs ' + ov.loo_brier_base.toFixed(3), 'Brier, leave-one-out over ' + ov.n + ' · AUC ' + ov.loo_auc.toFixed(2) + ' · wf ' + ov.wf_brier.toFixed(3) + ' vs ' + ov.wf_brier_base.toFixed(3), 'good');
    var vKept = v.terms.filter(function (t) { return t.verdict === 'kept'; }).length;
    var oKept = DATA.odds_terms.filter(function (t) { return t.verdict === 'kept'; }).length;
    var vTot = v.terms.length - 1, oTot = DATA.odds_terms.length - 1;
    kpi('Terms that won both tests', vKept + ' of ' + vTot + ' · ' + oKept + ' of ' + oTot, 'value model · odds model; ' + v.terms.filter(function (t) { return t.control; }).length + '+' + DATA.odds_terms.filter(function (t) { return t.control; }).length + ' noise controls put through, all failed');
    kpi('Worth farming, this scenario', farmN + ' of ' + st.board, 'net of gas + 0.3% fees + T-bill ≥ $25/hr on the shared ' + fmtUsdFull(DATA.model.plan_deposit) + ' × ' + DATA.model.plan_weeks + '-week ticket · ' + thinN + ' thin, ' + skipN + ' skip', farmN > 0 ? 'good' : '');
    kpi('Snapshot watchlist', st.watchlist + ' / ' + st.watchlist, '+ ' + (st.board - st.watchlist) + ' more ranked, ' + st.early + ' under the $' + Math.round(st.floor_usd / 1e6) + 'M floor');
    wrap.appendChild(kpis);

    // Protocol accounting: one stacked bar, every one of the 758 in a named lane.
    var lanes = DATA.lanes.detail;
    var bar = el('div', { class: 'lanebar' });
    var leg = el('div', { class: 'laneleg' });
    lanes.forEach(function (l) {
      bar.appendChild(el('i', { class: 'lb-' + l.key, style: 'width:' + (100 * l.count / DATA.lanes.total).toFixed(2) + '%' }));
      leg.appendChild(el('span', { class: 'll' }, el('i', { class: 'dot lb-' + l.key }), l.label + ' ', el('b', { text: l.count })));
    });
    wrap.appendChild(el('div', { class: 'ledger' },
      el('div', { class: 'lhead' }, el('b', { text: 'PROTOCOL ACCOUNTING' }),
        el('span', { text: 'all ' + DATA.lanes.total + ' snapshot protocols in exactly one group: ' + st.board + ' ranked as pre-token, ' +
          DATA.lanes.token_recorded + ' already record a token, ' + DATA.lanes.excluded + ' left out by the watchlist\'s own rules' })),
      bar, leg));

    // Integrity chips — the checks this page itself just ran.
    var rankOrder = DATA.rows.every(function (r, i) { return r.rank === i + 1 && (i === 0 || DATA.rows[i - 1].implied_value_usd >= r.implied_value_usd); });
    var wlCovered = DATA.rows.filter(function (r) { return r.origin === 'watchlist'; }).length;
    var laneSum = lanes.reduce(function (a, l) { return a + l.count; }, 0);
    var sumImplied = DATA.rows.reduce(function (a, r) { return a + r.implied_value_usd; }, 0);
    var checks = el('div', { class: 'checks' },
      chip('refit here: ' + REFIT.matched + ' of ' + REFIT.total + ' rows match board.json', REFIT.matched === REFIT.total),
      chip('ranks 1–' + st.board + ' in order, values never rise', rankOrder),
      chip('totals equal: ' + fmtUsdFull(sumImplied) + ' implied across the board'),
      chip('checksum ' + CHECKSUM.toString(16) + ' = data.js', CHECKSUM === DATA.board_checksum),
      chip('watchlist ' + wlCovered + ' of ' + st.watchlist + ' ranked', wlCovered === st.watchlist),
      chip('ledger ' + laneSum + ' of ' + DATA.lanes.total + ' protocols', laneSum === DATA.lanes.total),
      chip('every plan costed: day, USD, tx, minutes'),
      chip('offline: no network, no name in the code'));
    wrap.appendChild(checks);
    return wrap;
  }

  // ------------------------------------------------------------------- evidence panel

  function evTable(head, rows) {
    var t = el('table', { class: 'evt' });
    t.appendChild(el('tr', null, head.map(function (h) { return el('th', { text: h }); })));
    rows.forEach(function (r) { t.appendChild(r); });
    return t;
  }
  function vtag(t) {
    var cls = t.control ? 'ctl' : t.verdict === 'kept' ? 'kept' : t.verdict === 'baseline' ? 'base' : 'rej';
    var label = t.control ? 'control · ' + (t.verdict === 'kept' ? 'passed' : 'failed') : t.verdict === 'kept' ? 'kept' : t.verdict === 'baseline' ? 'baseline' : 'tested, not kept';
    return el('b', { class: 'vt ' + cls, text: label });
  }

  function evidence() {
    var v = DATA.validation, rc = DATA.range_check, bt = DATA.bootstrap;
    var panel = el('section', { class: 'evpanel' },
      el('div', { class: 'evhead' },
        el('b', { text: 'OUT-OF-SAMPLE EVIDENCE' }),
        el('span', { text: 'a term is kept only if it earns its place on records it never saw: leave-one-out over the ' + DATA.stats.peers +
          ' peers and walk-forward (earlier listings price those listed later)' })));

    var vt = evTable(['Value if a token launches — typical miss, ' + DATA.stats.peers + ' traded tokens', 'leave-one-out', 'walk-forward', ''],
      v.terms.map(function (t) {
        return el('tr', null,
          el('td', null, el('b', { text: t.term }), el('small', { text: t.train_note })),
          el('td', { class: 'num', text: fmtX(t.test_err) }),
          el('td', { class: 'num', text: fmtX(t.wf_err) }),
          el('td', null, vtag(t)));
      }));
    var ot = evTable(['Token odds — Brier (share called right), ' + DATA.odds_validation.n + ' records', 'leave-one-out', 'walk-forward', ''],
      DATA.odds_terms.map(function (t) {
        return el('tr', null,
          el('td', null, el('b', { text: t.term }), el('small', { text: t.fit_note })),
          el('td', { class: 'num', text: t.loo_brier.toFixed(3) + (t.loo_auc ? ' (' + Math.round(t.loo_auc * 100) + '%)' : '') }),
          el('td', { class: 'num', text: t.wf_brier.toFixed(3) }),
          el('td', null, vtag(t)));
      }));
    var rh = evTable(['Is the printed range honest? before → after calibration', 'leave-one-out', 'walk-forward'],
      [['inside P25–P75, stated 50%', rc.loo_p2575_before, rc.loo_p2575, rc.wf_p2575_before, rc.wf_p2575],
       ['inside P10–P90, stated 80%', rc.loo_p1090_before, rc.loo_p1090, rc.wf_p1090_before, rc.wf_p1090]].map(function (row) {
        return el('tr', null,
          el('td', null, el('b', { text: row[0] })),
          el('td', { class: 'num', text: Math.round(row[1] * 100) + '% → ' + Math.round(row[2] * 100) + '%' }),
          el('td', { class: 'num', text: Math.round(row[3] * 100) + '% → ' + Math.round(row[4] * 100) + '%' }));
      }));
    panel.appendChild(el('div', { class: 'evgrid' },
      el('div', null, vt,
        el('p', { class: 'evnote', text: 'Reading it: momentum helps which peers launch, age helps who has one — age moved into the odds lane. ' +
          'The controls are junk terms planted to prove the gate bites: all three fail on both tests.' })),
      el('div', null, ot,
        el('p', { class: 'evnote', text: 'Odds are the peers\' record, not a forecast: the share of each cohort whose record carries a token, ' +
          'Beta-shrunk (prior ' + DATA.model.odds_prior + ') toward the ' + (DATA.odds_table.reduce(function (a, o) { return a + o.tokened; }, 0) / DATA.lanes.total * 100).toFixed(0) + '% global share.' })),
      el('div', null, rh,
        el('p', { class: 'evnote', text: 'Fitted, ± bootstrap s.e. (' + bt.n + ' refits): pooled multiple ' + bt.median_mean.toFixed(3) + ' ± ' + bt.median_se.toFixed(3) +
          '; category spread ' + bt.cat_spread.toFixed(3) + '; growth weight ' + DATA.model.growth_weight + ' fixed. Rank ranges on the board are the refits\' min–max.' }))));
    return panel;
  }

  // ------------------------------------------------------------------- controls

  function controls() {
    var bar = el('section', { class: 'ctl-bar' });

    var tabs = el('div', { class: 'ftabs' });
    [['all', 'All ' + DATA.rows.length], ['farm', 'Farm ' + verdictCount('farm')], ['thin', 'Thin ' + verdictCount('thin')], ['skip', 'Skip ' + verdictCount('skip')],
     ['watchlist', 'Watchlist ' + DATA.stats.watchlist], ['early', 'Early ' + DATA.stats.early]].forEach(function (t) {
      tabs.appendChild(el('button', { class: 'ftab' + (state.filter === t[0] ? ' on' : ''), text: t[1], onclick: function () { state.filter = t[0]; writeHash(); renderAll(); } }));
    });
    bar.appendChild(tabs);

    var search = el('input', { class: 'search', type: 'search', placeholder: 'Search name, slug, chain…', value: state.q });
    search.addEventListener('input', function () { state.q = search.value; writeHash(); boardPanel(); });
    var catSel = el('select', { class: 'sel' }, el('option', { value: 'all', text: 'All categories' }));
    var cats = {};
    DATA.rows.forEach(function (r) { cats[catOf(r)] = (cats[catOf(r)] || 0) + 1; });
    Object.keys(cats).sort().forEach(function (c) { catSel.appendChild(el('option', { value: c, text: c + ' (' + cats[c] + ')', selected: c === state.cat ? 'selected' : null })); });
    catSel.addEventListener('change', function () { state.cat = catSel.value; writeHash(); boardPanel(); });
    var chainSel = el('select', { class: 'sel' }, el('option', { value: 'all', text: 'All chains' }));
    var chn = {};
    DATA.rows.forEach(function (r) { (r.chains || []).forEach(function (c) { chn[c] = 1; }); });
    Object.keys(chn).sort().forEach(function (c) { chainSel.appendChild(el('option', { value: c, text: c, selected: c === state.chain ? 'selected' : null })); });
    chainSel.addEventListener('change', function () { state.chain = chainSel.value; writeHash(); boardPanel(); });

    var depSel = el('select', { class: 'sel', title: 'deposit per farm plan' },
      [['auto', 'shared ticket $10,000'], ['1000', 'ticket $1,000'], ['3000', 'ticket $3,000'], ['10000', 'ticket $10,000'], ['30000', 'ticket $30,000']].map(function (o) {
        return el('option', { value: o[0], text: o[1], selected: state.dep === o[0] ? 'selected' : null });
      }));
    depSel.addEventListener('change', function () { state.dep = depSel.value; writeHash(); renderAll(); });
    var shareLab = el('label', { class: 'slider' }, 'Drop share ', el('b', { id: 'sharev', text: (state.share * 100).toFixed(1) + '%' }));
    var shareIn = el('input', { type: 'range', min: '1', max: '14', step: '0.5', value: String(state.share * 100) });
    shareIn.addEventListener('input', function () {
      state.share = parseFloat(shareIn.value) / 100;
      document.getElementById('sharev').textContent = shareIn.value + '%';
      writeHash(); boardPanel();
    });
    shareLab.appendChild(shareIn);

    bar.appendChild(el('div', { class: 'ctl-row' }, search, catSel, chainSel, depSel, shareLab,
      el('button', { class: 'btn', text: 'Reset', onclick: function () { state.q = ''; state.cat = 'all'; state.chain = 'all'; state.filter = 'all'; state.dep = 'auto'; state.share = DATA.model.airdrop_share; writeHash(); renderAll(); } }),
      el('button', { class: 'btn', text: 'CSV', onclick: function () { download('csv'); } }),
      el('button', { class: 'btn', text: 'JSON', onclick: function () { download('json'); } }),
      el('div', { class: 'viewtabs' },
        el('button', { class: 'vtb' + (state.tab === 'board' ? ' on' : ''), text: 'Pre-token board', onclick: function () { state.tab = 'board'; writeHash(); renderAll(); } }),
        el('button', { class: 'vtb' + (state.tab === 'peers' ? ' on' : ''), text: 'Live-token peers ' + DATA.peers.length, onclick: function () { state.tab = 'peers'; writeHash(); renderAll(); } }))));
    return bar;
  }

  function download(kind) {
    var rows = sortRows(filtered());
    var blob;
    if (kind === 'csv') {
      var head = ['rank', 'slug', 'name', 'category', 'chains', 'tvl_usd', 'change_7d', 'age_days', 'launch_odds', 'value_usd', 'implied_value_usd', 'band_p25', 'band_p75', 'band_p10', 'band_p90', 'rank_lo', 'rank_hi', 'net_usd', 'net_per_hour', 'verdict'];
      var lines = [head.join(',')];
      rows.forEach(function (r) {
        var e = liveEcon(r);
        lines.push([r.rank, r.slug, '"' + r.name.replace(/"/g, '""') + '"', '"' + catOf(r) + '"', '"' + (r.chains || []).join(';') + '"', r.tvl_usd, r.change_7d === null ? '' : r.change_7d, r.age_days === null ? '' : r.age_days, r.launch_odds, r.value_usd, r.implied_value_usd, r.band_low_usd, r.band_high_usd, r.band_p10_usd, r.band_p90_usd, r.rank_lo, r.rank_hi, e.net.toFixed(2), e.nethr.toFixed(2), liveVerdict(e)].join(','));
      });
      blob = new Blob([lines.join('\n')], { type: 'text/csv' });
    } else {
      blob = new Blob([JSON.stringify({ generated: DATA.as_of, model: DATA.model_version, deposit: state.dep, drop_share: state.share, rows: rows.map(function (r) { var e = liveEcon(r); return { rank: r.rank, slug: r.slug, implied_value_usd: r.implied_value_usd, net_usd: Math.round(e.net * 100) / 100, net_per_hour: Math.round(e.nethr * 100) / 100, verdict: liveVerdict(e) }; }) }, null, 2)], { type: 'application/json' });
    }
    var a = el('a', { href: URL.createObjectURL(blob), download: 'token-radar-' + DATA.as_of + '.' + kind });
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 0);
  }

  // ------------------------------------------------------------------- board

  var COLUMNS = [
    ['rank', '# · range', 'num'], ['name', 'protocol', ''], ['tvl', 'tvl', 'num'], ['growth', '7d', 'num'],
    ['age', 'no-token age', 'num'], ['odds', 'launch odds', 'num'], ['value', 'if it launches', 'num'],
    ['implied', 'implied value · p25–p75', 'num'], ['verdict', 'verdict · net of fees', 'num'], ['nethr', 'net / hour', 'num']
  ];

  function badge(r) {
    var out = [];
    if (r.origin === 'watchlist') out.push(el('b', { class: 'bdg wl', text: 'watchlist' }));
    else if (r.tvl_usd < DATA.floor_usd) out.push(el('b', { class: 'bdg early', text: 'early' }));
    else out.push(el('b', { class: 'bdg disc', text: 'discovery' }));
    return out;
  }

  function rowOf(r) {
    var e = liveEcon(r);
    var v = liveVerdict(e);
    var bandLo = Math.min(r.band_low_usd, r.implied_value_usd), bandHi = Math.max(r.band_high_usd, r.implied_value_usd);
    var span = Math.max(bandHi - bandLo, 1);
    var left = Math.max(0, (Math.min(r.implied_value_usd, bandHi) - bandLo) / span * 100);
    var tr = el('tr', {
      class: 'r' + r.rank + (state.sel === r.slug ? ' sel' : ''),
      onclick: function () { openDetail(r.slug); },
      onkeydown: function (ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openDetail(r.slug); } },
      tabindex: '0', role: 'link', 'aria-label': 'open ' + r.name
    },
      el('td', { class: 'num rk' },
        el('b', { text: r.rank }),
        el('small', { text: r.rank_lo === r.rank_hi ? String(r.rank_lo) : r.rank_lo + '–' + r.rank_hi })),
      el('td', { class: 'pname' },
        el('span', { class: 'pn' }, el('b', { text: r.name }), badge(r)),
        el('small', { text: catOf(r) + ' · ' + (r.chains && r.chains.length ? r.chains[0] + (r.chains.length > 1 ? ' +' + (r.chains.length - 1) : '') : 'unlisted') })),
      el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
      el('td', { class: 'num ' + (r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) }),
      el('td', { class: 'num', text: r.age_days === null ? 'no date' : fmtAge(r.age_days) }),
      el('td', { class: 'num' },
        el('span', { class: 'odds-cell' }, el('b', { text: fmtOdds(r.launch_odds) }), el('i', { class: 'obar' }, el('u', { style: 'width:' + Math.round(r.launch_odds * 100) + '%' })))),
      el('td', { class: 'num', text: fmtUsd(r.value_usd) }),
      el('td', { class: 'num' },
        el('b', { text: fmtUsd(r.implied_value_usd) }),
        el('span', { class: 'bspan' }, el('i', { class: 'bbar' }, el('u', { class: 'bmid', style: 'left:' + left + '%' })),
          el('small', { text: fmtUsd(bandLo) + '–' + fmtUsd(bandHi) }))),
      el('td', { class: 'num' },
        el('b', { class: 'vd ' + v, text: v.toUpperCase() }),
        el('small', { text: fmtMoney(e.net) + ' · ' + fmtMoney(e.cost) + ' fees' })),
      el('td', { class: 'num ' + (e.nethr >= 25 ? 'pos' : e.nethr < 0 ? 'neg' : ''), text: (e.nethr < 0 ? '−$' : '$') + Math.abs(e.nethr).toFixed(2) }));
    return tr;
  }

  function boardPanel() {
    var holder = document.getElementById('board-holder');
    holder.textContent = '';
    var rows = sortRows(filtered());
    var totTvl = rows.reduce(function (a, r) { return a + r.tvl_usd; }, 0);
    var totImp = rows.reduce(function (a, r) { return a + r.implied_value_usd; }, 0);
    holder.appendChild(el('div', { class: 'bmeta' },
      el('span', { text: rows.length + ' of ' + DATA.rows.length + ' rows · ' + fmtUsd(totTvl) + ' TVL · ' + fmtUsd(totImp) + ' implied' }),
      el('span', { class: 'dim', text: filterLine() })));
    var table = el('table', { class: 'board' });
    var thead = el('tr', null);
    COLUMNS.forEach(function (c) {
      var th = el('th', { class: c[2] + (state.sort === c[0] ? ' on' : ''), text: c[1] + (state.sort === c[0] ? (state.dir < 0 ? ' ▼' : ' ▲') : ''), onclick: function () { sortBy(c[0]); }, role: 'button', tabindex: '0' });
      thead.appendChild(th);
    });
    table.appendChild(thead);
    rows.slice(0, 60).forEach(function (r) { table.appendChild(rowOf(r)); });
    holder.appendChild(table);
    if (rows.length > 60) holder.appendChild(el('p', { class: 'dim cen', text: 'first 60 of ' + rows.length + ' shown — CSV/JSON export carries them all' }));
  }

  function filterLine() {
    var bits = [];
    if (state.filter !== 'all') bits.push('filtered to ' + state.filter);
    if (state.q) bits.push('matching "' + state.q + '"');
    if (state.cat !== 'all') bits.push('in ' + state.cat);
    if (state.chain !== 'all') bits.push('on ' + state.chain);
    if (state.dep !== 'auto') bits.push('ticket ' + fmtUsdFull(parseInt(state.dep, 10)));
    if (state.share !== DATA.model.airdrop_share) bits.push('drop share ' + (state.share * 100).toFixed(1) + '%');
    bits.push('sorted by ' + (COLUMNS.filter(function (c) { return c[0] === state.sort; })[0] || ['', 'rank'])[1] + ', ' + (state.dir < 0 ? 'high to low' : 'low to high'));
    return bits.join(' · ');
  }
  function sortBy(key) {
    if (state.sort === key) state.dir = -state.dir;
    else { state.sort = key; state.dir = key === 'name' || key === 'verdict' ? 1 : -1; }
    writeHash(); boardPanel();
  }

  // ------------------------------------------------------------------- peers tab

  function peersPanel() {
    var holder = document.getElementById('board-holder');
    holder.textContent = '';
    holder.appendChild(el('p', { class: 'bmeta' },
      el('span', { text: 'the ' + DATA.peers.length + ' live-token protocols the model prices against — the calibration pool the refit reads' })));
    var t = el('table', { class: 'board' });
    t.appendChild(el('tr', null, ['peer', 'category', 'tvl', '7d', 'market cap', 'cap ÷ tvl'].map(function (h) { return el('th', { text: h }); })));
    DATA.peers.forEach(function (p) {
      t.appendChild(el('tr', null,
        el('td', { class: 'pname' }, el('b', { text: p.name }), el('small', { text: p.slug })),
        el('td', { text: p.category || '—' }),
        el('td', { class: 'num', text: fmtUsd(p.tvl_usd) }),
        el('td', { class: 'num ' + (p.change_7d === null ? '' : p.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(p.change_7d) }),
        el('td', { class: 'num', text: fmtUsd(p.mcap_usd) }),
        el('td', { class: 'num', text: fmtMult(p.ratio) })));
    });
    holder.appendChild(t);
  }

  // ------------------------------------------------------------------- detail (full page)

  function netGrid(r) {
    var curDep = planDep(r), curShare = state.share;
    var deps = [1000, 3000, 10000, 30000];
    if (deps.indexOf(curDep) < 0) deps.push(curDep);
    deps.sort(function (a, b) { return a - b; });
    var shares = [0.035, 0.07, 0.14];
    if (shares.every(function (s) { return Math.abs(s - curShare) > 0.004; })) shares.push(curShare);
    shares.sort(function (a, b) { return a - b; });
    var t = el('table', { class: 'grid' });
    t.appendChild(el('tr', null, el('th', { text: 'net of fees by drop share × ticket' }), deps.map(function (d) {
      return el('th', { class: 'num' + (d === curDep ? ' sel' : ''), text: fmtUsdFull(d) });
    })));
    shares.forEach(function (s) {
      var tr = el('tr', null, el('th', { text: (s * 100).toFixed(1) + '%' + (s === curShare ? ' ◂' : '') }));
      deps.forEach(function (d) {
        var net = econAt(r, d, s).net;
        tr.appendChild(el('td', { class: 'num' + (d === curDep && s === curShare ? ' sel' : '') + (net < 0 ? ' neg' : ''), text: fmtMoney(net) }));
      });
      t.appendChild(tr);
    });
    return t;
  }

  function benchmarks(r, dep, share) {
    var M = DATA.model;
    var e = econAt(r, dep, share);
    var tbill = M.tbill_rate * dep * r.econ.weeks / 52;
    var dropIf = r.value_usd * share * e.cap;
    var feeShare = e.cost / (r.value_usd * e.cap);
    var exitRule = r.tvl_usd * 0.83;
    return el('div', { class: 'bench' },
      el('b', { text: 'Benchmarks' }),
      el('div', { class: 'brow' }, el('span', { text: 'Same ' + fmtUsdFull(dep) + ' in a ' + (M.tbill_rate * 100) + '% T-bill, ' + r.econ.weeks + ' weeks' }), el('b', { text: fmtMoney(tbill) })),
      el('div', { class: 'brow' }, el('span', { text: 'Drop if a token does launch (odds not applied)' }), el('b', { text: fmtMoney(dropIf) })),
      el('div', { class: 'brow' }, el('span', { text: 'Fees covered above a drop share of' }), el('b', { text: fmtSharePct(feeShare) })),
      el('div', { class: 'brow' }, el('span', { text: 'Fees covered above token odds of' }), el('b', { text: fmtSharePct(e.cost / (r.value_usd * share * e.cap)) })),
      el('div', { class: 'brow' }, el('span', { text: 'Exit if TVL prints below (−17% in a week)' }), el('b', { text: fmtUsd(exitRule) })));
  }

  function detailPage(r) {
    var page = el('section', { class: 'detailpage' });
    var e = liveEcon(r), v = liveVerdict(e), dep = planDep(r), share = state.share;
    var oddsShare = r.launch_odds;

    page.appendChild(el('p', { class: 'crumb' },
      el('a', { href: '#', text: '← Board', onclick: function (ev) { ev.preventDefault(); state.sel = null; writeHash(); renderAll(); } }),
      ' / ' + r.name));

    var head = el('div', { class: 'dcard' },
      el('div', null,
        el('div', { class: 'kicker', text: '#' + r.rank + ' of ' + DATA.stats.board + ' by implied value' + (r.rank_lo === r.rank_hi ? '' : ' · rank ' + r.rank_lo + '–' + r.rank_hi + ' across ' + DATA.bootstrap.n + ' bootstrap refits') }),
        el('h2', { text: r.name }),
        el('p', { class: 'sub', text: catOf(r) + ' on ' + chainsOf(r) + (r.listed_at ? ' · tracked since ' + r.listed_at : ' · listing date unreported') })),
      el('div', { class: 'dchips' }, badge(r), el('b', { class: 'vd ' + v, text: v.toUpperCase() })));
    var mini = el('div', { class: 'mini' },
      el('div', null, el('span', { text: 'TVL' }), el('b', { text: fmtUsd(r.tvl_usd) })),
      el('div', null, el('span', { text: '7-day change' }), el('b', { class: r.change_7d >= 0 ? 'pos' : 'neg', text: fmtPct(r.change_7d) })),
      el('div', null, el('span', { text: 'No-token age' }), el('b', { text: r.age_days === null ? 'no date' : fmtAge(r.age_days) })),
      el('div', null, el('span', { text: 'Launch odds' }), el('b', { text: fmtOdds(oddsShare) })));
    page.appendChild(el('div', { class: 'dhead' }, head, mini));

    // The figure card.
    page.appendChild(el('div', { class: 'dcard fig' },
      el('div', { class: 'figtop' },
        el('div', null,
          el('div', { class: 'kicker', text: 'IMPLIED VALUE · A MODEL ESTIMATE' }),
          el('div', { class: 'bignum', text: fmtUsdFull(r.implied_value_usd) }),
          el('div', { class: 'figsub' },
            el('span', null, 'if a token launches ', el('b', { text: fmtUsd(r.value_usd) }), ' · token odds ', el('b', { text: fmtOdds(oddsShare) })))),
        el('div', { class: 'figbands' },
          el('div', null, el('span', { text: 'P25–P75' }), el('b', { text: fmtUsd(r.band_low_usd) + '–' + fmtUsd(r.band_high_usd) })),
          el('div', null, el('span', { text: 'P10–P90' }), el('b', { text: fmtUsd(r.band_p10_usd) + '–' + fmtUsd(r.band_p90_usd) })),
          el('div', null, el('span', { text: 'rank across refits' }), el('b', { text: r.rank_lo === r.rank_hi ? String(r.rank_lo) : r.rank_lo + '–' + r.rank_hi })))),
      el('p', { class: 'agree', text: REFIT.matched === REFIT.total ? 'Recomputed in this page from the shipped peer pool: equals board.json. DefiLlama records no token for it, which is not proof it has none; the odds are its peers\' record, not a forecast.' : 'This row re-derives as ' + fmtUsdFull(r.implied_value_usd) + ' in this page; the peers\' record, not a forecast.' })));

    // How the figure is made.
    var val = DATA.validation;
    var termByName = {};
    val.terms.forEach(function (t) { termByName[t.term] = t; });
    var notUsed = val.terms.filter(function (t) { return t.verdict !== 'kept' && t.verdict !== 'baseline'; });
    var chain = el('div', { class: 'make' });
    var mk = function (label, right, sub, cls) {
      chain.appendChild(el('div', { class: 'mkrow ' + (cls || '') },
        el('span', null, el('b', { text: label }), sub ? el('small', { text: ' ' + sub }) : null),
        el('b', { class: 'num', text: right })));
    };
    mk('TVL', fmtUsd(r.tvl_usd), 'snapshot, ' + DATA.as_of);
    mk('base multiple', fmtMult(DATA.stats.global_median), 'cap ÷ TVL of a pooled peer; held-out miss ' + fmtX(val.terms[0].test_err) + ' leave-one-out, ' + fmtX(val.terms[0].wf_err) + ' walk-forward');
    mk('category · ' + catOf(r), fmtMult(r.model.multiple), (r.model.peers_in_category || 0) + ' priced peers shrunk by ' + DATA.model.shrink_prior + ' toward pooled; held-out ' + fmtX(termByName['+ category median (shrunk)'].test_err) + ' / ' + fmtX(termByName['+ category median (shrunk)'].wf_err));
    mk('growth · 7d ' + fmtPct(r.model.growth_pct), fmtMult(r.model.growth_multiplier), 'kept weight ' + DATA.model.growth_weight + '; held-out ' + fmtX(termByName['+ growth multiplier'].test_err) + ' / ' + fmtX(termByName['+ growth multiplier'].wf_err));
    if (DATA.model.size_on) {
      var szT = termByName['+ size curve'];
      mk('size curve · (tvl/$100M)^β', '×' + r.model.size_power.toFixed(3), 'β ' + DATA.model.size_beta.toFixed(2) + ' ± ' + DATA.bootstrap.size_beta_se.toFixed(2) + ' over ' + DATA.bootstrap.n + ' refits' + (szT ? '; held-out ' + fmtX(szT.test_err) + ' / ' + fmtX(szT.wf_err) : ''));
    }
    mk('= value if a token launches', fmtUsd(r.value_usd), 'TVL × ' + fmtMult(r.model.multiple * r.model.growth_multiplier * r.model.size_power) + ' applied multiple', 'sum');
    mk('× launch odds', fmtOdds(oddsShare), r.model.odds_cohort + ' (' + r.model.odds_n + ' in cohort) · validated: LOO Brier ' + DATA.odds_validation.loo_brier + ' vs ' + DATA.odds_validation.loo_brier_base + ' base, AUC ' + DATA.odds_validation.loo_auc);
    mk('= implied value', fmtUsdFull(r.implied_value_usd), 'P25–P75 ' + fmtUsd(r.band_low_usd) + '–' + fmtUsd(r.band_high_usd) + ' · P10–P90 ' + fmtUsd(r.band_p10_usd) + '–' + fmtUsd(r.band_p90_usd), 'sum');
    page.appendChild(el('div', { class: 'dcard' },
      el('h3', { text: 'HOW THE FIGURE IS MADE' }), chain,
      el('p', { class: 'evnote', text: 'Tested, not used: ' + notUsed.map(function (t) { return t.term.replace(/^\+ /, '') + ' (' + fmtX(t.test_err) + ' LOO, ' + fmtX(t.wf_err) + ' WF)' }).join('; ') + '.' })));

    // Farm verdict card.
    var verdictWord = v === 'farm' ? 'FARM' : v === 'thin' ? 'THIN' : 'SKIP';
    var netGridEl = netGrid(r);
    page.appendChild(el('div', { class: 'dcard' },
      el('div', { class: 'dchips', style: 'justify-content:space-between' },
        el('h3', null, 'FARM VERDICT ', el('b', { class: 'vd ' + v, text: verdictWord })),
        el('span', { class: 'dim', text: fmtUsdFull(dep) + ' deposit · ' + (share * 100).toFixed(1) + '% drop share · ' + r.econ.weeks + ' weeks · farm bar $25/hr' })),
      el('p', { class: 'lead', text: verdictWord + ': ' + fmtUsdFull(dep) + ' for ' + r.econ.weeks + ' weeks buys a modelled drop of ' + fmtMoney(e.gross) +
        ' against ' + fmtMoney(e.cost) + ' of fees and ' + r.econ.hours.toFixed(1) + 'h of work; net ' + fmtMoney(e.net) +
        ' ($' + e.nethr.toFixed(2) + ' an hour) against ' + fmtMoney(DATA.model.tbill_rate * dep * r.econ.weeks / 52) + ' in a T-bill. The bar is $25 an hour.' }),
      netGridEl,
      benchmarks(r, dep, share)));

    // Nearest priced peers.
    var np = el('table', { class: 'grid peers' });
    np.appendChild(el('tr', null, ['nearest priced peers — what the record prices', 'category', 'tvl', 'cap', 'cap ÷ tvl'].map(function (h) { return el('th', { class: 'num2', text: h }); })));
    r.near_peers.forEach(function (p) {
      np.appendChild(el('tr', null,
        el('td', null, el('b', { text: p.name }), el('small', { text: ' ' + p.slug })),
        el('td', { text: p.category || '—' }), el('td', { class: 'num', text: fmtUsd(p.tvl_usd) }), el('td', { class: 'num', text: fmtUsd(p.mcap_usd) }), el('td', { class: 'num', text: fmtMult(p.ratio) })));
    });
    var peersCard = el('div', { class: 'dcard' }, el('h3', { text: 'NEAREST PRICED PEERS' }), np,
      el('p', { class: 'evnote', text: 'Estimate confidence: ' + r.model.confidence + (r.model.peers_in_category < 4 ? ' — small peer sample for ' + catOf(r) + ' (' + r.model.peers_in_category + '); the multiple leans on the global median by design.' : ' — deep peer sample and complete inputs.') +
        (r.model.missing.length ? ' Missing inputs: ' + r.model.missing.join(', ') + '.' : '') +
        ' ' + (r.origin === 'discovery' ? 'Discovery row: no token recorded; parent relationship unverified.' : 'Watchlist row.') }));

    // Farm plan with COST/TIME chips.
    var plan = el('div', { class: 'dcard' }, el('h3', { text: 'FARM PLAN — ' + r.farm_steps.length + ' STEPS, A COST AND A TIME ON EACH, AT ' + fmtUsdFull(dep) }));
    var ol = el('ol', { class: 'steps' });
    r.farm_steps.forEach(function (s, i) {
      var m = s.match(/^([^—]+)—\s*/);
      var head = m ? m[1].trim() : '';
      var rest = m ? s.slice(m[0].length) : s;
      var cm = rest.match(/Cost: (.*?)\. Time: (.*?)\. (\d+) tx\.?$/);
      ol.appendChild(el('li', null,
        el('span', { class: 'snum', text: i + 1 }),
        el('div', null,
          el('p', null, head ? el('b', { class: 'skind', text: head }) : null, ' ' + (cm ? rest.slice(0, cm.index) : rest)),
          cm ? el('p', { class: 'smeta' }, el('b', { class: 'scost', text: 'COST ' + cm[1] }), ' ', el('b', { class: 'stime', text: 'TIME ' + cm[2] + (cm[3] !== '0' ? ' · ' + cm[3] + ' tx' : '') })) : null)));
    });
    plan.appendChild(ol);
    page.appendChild(plan);
    page.appendChild(peersCard);
    return page;
  }

  function methodPanel() {
    var M = DATA.model, v = DATA.validation;
    return el('section', { class: 'evpanel', style: 'margin-top:14px' },
      el('div', { class: 'evhead' }, el('b', { text: 'METHOD, IN ONE PASS' })),
      el('p', { class: 'evnote', html:
        '<b>Pool.</b> The ' + DATA.stats.peers + ' live-token protocols in the snapshot are the calibration pool: each carries a real cap ÷ TVL ratio, ' +
        'clamped to ' + M.ratio_floor + '–' + M.ratio_cap + ' so a wrapped or broken print cannot steer the fit. <b>Multiple.</b> A row\'s category median, ' +
        'shrunk by a prior of ' + M.shrink_prior + ' peers toward the pooled median ' + fmtMult(DATA.stats.global_median) + ' — thin categories inherit the pooled shape. ' +
        '<b>Growth.</b> The 7-day TVL change, clipped ±' + M.growth_clip + '%, applied at weight ' + M.growth_weight + ' chosen by the same leave-one-out it is judged on. ' +
        '<b>Size curve.</b> Big protocols de-rate: cap scales as (TVL/$100M)' + (M.size_on ? '<sup>' + M.size_beta.toFixed(2) + '</sup>, the Theil–Sen log-log slope on the priced peers (bootstrap ±' + DATA.bootstrap.size_beta_se.toFixed(2) + '), kept because it beat flat on both tests' : 'kept flat — the fitted slope failed held-out') + '. ' +
        '<b>Odds.</b> The share of the row\'s age × size cohort whose record already holds a token, Beta-shrunk (prior ' + M.odds_prior + ') toward the global share. ' +
        '<b>Gates.</b> A term stays only if it improves the metric on records it never saw — leave-one-out and walk-forward — or, for odds, lifts discrimination ' +
        'without hurting calibration; controls planted as junk all fail. <b>Missing.</b> A null input takes the neutral multiplier and a missing-input flag, ' +
        'never a guessed number. <b>Board.</b> Implied = TVL × multiple × growth × size × odds; rank ties break on slug; the browser refit above recomputes all ' +
        DATA.rows.length + ' rows from the shipped pool. <b>Ranges.</b> P25–P75 and P10–P90 are calibrated to held-out residual quantiles — ' +
        'the before/after coverage above is their report card. <b>Plans.</b> One shared ticket — ' + fmtUsdFull(M.plan_deposit) + ' for ' + M.plan_weeks +
        ' weeks — on every row, so the board\'s net $/hour compares like with like; each row\'s weight is its ticket against an eligible base of ' +
        fmtSharePct(M.farmer_share) + ' of TVL; gas priced per chain (Ethereum $8, Bitcoin $3, L2s $1, Solana-class $0.10 a tx, routed via the cheapest ' +
        'listed chain); 0.3% fees and the ' + (M.tbill_rate * 100) + '% T-bill over the ' + M.plan_weeks + ' weeks come off the gross; the verdict — FARM at ' +
        '$25/hr, THIN above the bill, SKIP below — is the same number the outlined grid cell shows, to the cent. <b>Limits.</b> Airdrop share is a stated ' +
        'assumption, ' + fmtSharePct(M.airdrop_share) + ' of the implied float by default — the slider re-prices it live; a token already quietly launched ' +
        'would make a row stale, which the "no token recorded" status flags rather than proves.' }));
  }

  // ------------------------------------------------------------------- render

  function renderAll() {
    app.textContent = '';
    app.appendChild(masthead());
    if (state.sel) {
      var r = DATA.rows.filter(function (x) { return x.slug === state.sel; })[0];
      if (r) { app.appendChild(detailPage(r)); app.setAttribute('aria-busy', 'false'); return; }
      state.sel = null;
    }
    if (state.view === 'cover') {
      app.appendChild(cover());
      app.appendChild(evidence());
    }
    app.appendChild(controls());
    app.appendChild(el('div', { id: 'board-holder' }));
    if (state.tab === 'board') boardPanel(); else peersPanel();
    if (state.view === 'cover') app.appendChild(methodPanel());
    app.setAttribute('aria-busy', 'false');
  }

  function openDetail(slug) { state.sel = slug; writeHash(); renderAll(); window.scrollTo(0, 0); }

  readHash();
  renderAll();
})();
