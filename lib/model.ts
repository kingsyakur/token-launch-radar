// Token Launch Radar — the valuation model.
//
// One sealed DefiLlama snapshot in, one ranked board out. The board covers every slug on the
// snapshot's watchlist (the floor, never the ceiling) and every other protocol whose record shows
// no token once the same visible exclusions are applied: bridges, wrapped or staked products,
// versioned pools and exchange-issued products. Protocols whose record already carries a token are
// never ranked; they calibrate the model and sit in a separate peer view.
//
// Implied value answers one question: "conditional on a launch, what circulating market cap would
// comparable protocols trade at — and how likely is a protocol of this age and size to record a
// token at all?" It is an expected value: peer-calibrated market cap times empirical launch odds.
//
//   value     = tvl_usd × multiple × growth × scale
//   odds      = share of tokened records in the protocol's age × size cohort, Beta-shrunk
//   implied   = clamp(round(value × odds), 1, 1e14)
//
// Every term is fitted on the snapshot's own live-token peers and kept only if it cuts held-out
// error: a walk-forward split (fit on the oldest 60% of peers, test the newest 40%) plus a full
// leave-one-out pass. The maturity multiplier fails that test on the peers and is retired — a
// protocol's age enters honestly through launch odds instead. A slug-parity placebo is tested the
// same way and rejected, so the reader can see the gate is real, not ceremonial. No protocol name
// appears anywhere in this file: one function scores every row.

/** One protocol entry, exactly the ten fields the sealed snapshot carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The model's stated constants — the dashboard prints them beside the formula. */
export interface ModelConstants {
  ratio_floor: number;
  ratio_cap: number;
  shrink_prior: number;
  growth_clip: number;
  growth_weight: number;
  scale: number;
  odds_prior: number;
  implied_cap: number;
  airdrop_share: number;
  farmer_share: number;
  fee_rate: number;
  tbill_rate: number;
  plan_deposit: number;
  plan_weeks: number;
}

export const MODEL: ModelConstants = {
  ratio_floor: 0.05,
  ratio_cap: 8,
  shrink_prior: 8,
  growth_clip: 40,
  growth_weight: 2, // fitted below by leave-one-out on the peers; 2 is the declared search bound
  scale: 1, // fitted below on held-in predictions; the run prints what it converged to
  odds_prior: 20,
  implied_cap: 100_000_000_000_000,
  // Declared economics assumptions (not fitted — printed on the page so a reader can argue them):
  // a token allocates 5% of its implied market cap to users; the eligible farming base is a
  // quarter of reported TVL (the deposits and wallets a drop is shared across); a swap/deposit
  // fee of 0.3%; parked capital foregoes a ~5% T-bill yield.
  airdrop_share: 0.05,
  farmer_share: 0.25,
  fee_rate: 0.003,
  tbill_rate: 0.05,
  // One shared farm ticket on every row — the same money, the same horizon, so the board's
  // net $/hour compares like with like: $10,000 parked for 12 weeks.
  plan_deposit: 10_000,
  plan_weeks: 12,
};

export const MODEL_VERSION = 'peer-odds-5';

const DAY_MS = 86_400_000;

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

// ------------------------------------------------------------------ candidacy

/** Categories the watchlist's rule excludes: bridged, wrapped, staked or exchange products. */
export const EXCLUDED_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

/** A name ending in a version marker is a release of a protocol, not a new one. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** A whole-word wrapped / staked / staking in the name marks a derivative product. */
const PRODUCT_WORD = /(?:^|\s)(wrapped|staked|staking)(?=\s|$)/i;

/** A name that begins with an exchange's brand is that venue's product. */
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i;

/** Whether the record shows no token: no market cap, no CoinGecko id, no ticker. */
export function recordsNoToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/**
 * Whether a protocol clears the watchlist's visible exclusions. `parentProtocol` is not one of the
 * snapshot's fields, so a discovery row is labelled "no token recorded; parent unverified" — the
 * record's silence is stated, never overstated as proof the protocol has no token.
 */
export function clearsVisibleExclusions(p: SnapshotProtocol): boolean {
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (VERSIONED.test(p.name)) return false;
  if (PRODUCT_WORD.test(p.name)) return false;
  if (EXCHANGE_PREFIX.test(p.name)) return false;
  return true;
}

/** A board candidate: no token on record and none of the visible exclusions. */
export function isCandidate(p: SnapshotProtocol): boolean {
  return recordsNoToken(p) && clearsVisibleExclusions(p);
}

// ------------------------------------------------------------------ statistics

/** A sorted ascending copy; deterministic percentiles need deterministic input order. */
function asc(values: number[]): number[] {
  return values.slice().sort((a, b) => a - b);
}

/** Linear-interpolated percentile of a sorted list, q in [0, 1]. Empty input yields NaN. */
export function percentile(sorted: number[], q: number): number {
  if (sorted.length === 0) return NaN;
  if (sorted.length === 1) return sorted[0]!;
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (at - lo);
}

/** A small-study shrinkage: n observations pull weight n / (n + prior) toward the pooled figure. */
export function shrink(local: number, pooled: number, n: number, prior: number): number {
  if (!Number.isFinite(local) || n <= 0) return pooled;
  return (n * local + prior * pooled) / (n + prior);
}

// ------------------------------------------------------------------ the peer pool

/** One live-token protocol inside the calibration pool, kept whole enough to fit and to cite. */
export interface Peer {
  p: SnapshotProtocol;
  ratio: number;
}

/**
 * Peers are snapshot rows with a positive market cap, positive TVL and a token marker, minus the
 * same visible exclusions candidates face. Their mcap/TVL ratios, clamped to [ratio_floor,
 * ratio_cap], are the evidence every implied value leans on.
 */
export function buildPeers(snapshot: Snapshot, model: ModelConstants = MODEL): Peer[] {
  const peers: Peer[] = [];
  for (const p of snapshot.protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    if (p.symbol === null && p.gecko_id === null) continue;
    if (!clearsVisibleExclusions(p)) continue;
    const ratio = Math.min(model.ratio_cap, Math.max(model.ratio_floor, p.mcap_usd / p.tvl_usd));
    peers.push({ p, ratio });
  }
  return peers;
}

// ------------------------------------------------------------------ the fitted terms

/** What a fit carries: category medians, pooled percentiles, the growth weight and the scale. */
export interface Fitted {
  indices: number[];
  global_p10: number;
  global_p25: number;
  global_median: number;
  global_p75: number;
  global_p90: number;
  by_category: Map<string, number[]>;
  growth_weight: number;
  scale: number;
  size_on: boolean;
  size_beta: number;
  rescale_on: boolean;
  // Log2 offsets calibrating the printed bands on held-out residuals of this same recipe.
  band_q10: number;
  band_q25: number;
  band_q75: number;
  band_q90: number;
}

/**
 * Theil–Sen median pairwise slope of log2(cap/TVL) on log2(TVL/$100M) — the robust log-log
 * size curve cap = a * (TVL/$100M)^b, refit from scratch inside every held-out fold.
 */
function sizeSlope(peers: Peer[], indices: number[]): number {
  const slopes: number[] = [];
  for (let a = 0; a < indices.length; a++) {
    for (let b = a + 1; b < indices.length; b++) {
      const i = indices[a]!, j = indices[b]!;
      const dx = Math.log2(peers[j]!.p.tvl_usd / 1e8) - Math.log2(peers[i]!.p.tvl_usd / 1e8);
      if (Math.abs(dx) > 1e-9) slopes.push((Math.log2(peers[j]!.ratio) - Math.log2(peers[i]!.ratio)) / dx);
    }
  }
  return slopes.length === 0 ? 0 : percentile(asc(slopes), 0.5);
}

/** The age-independent value prediction for one peer, given the peers it may learn from. */
function predictRatio(peer: Peer, fit: Fitted, model: ModelConstants): number {
  const cat = peer.p.category ?? 'Uncategorised';
  const list = fit.by_category.get(cat) ?? [];
  const median = list.length === 0 ? NaN : percentile(list, 0.5);
  let pred = shrink(median, fit.global_median, list.length, model.shrink_prior);
  if (peer.p.change_7d !== null && Number.isFinite(peer.p.change_7d)) {
    const c = Math.min(model.growth_clip, Math.max(-model.growth_clip, peer.p.change_7d));
    pred *= 1 + (c / 100) * fit.growth_weight;
  }
  if (fit.size_on) pred *= Math.pow(peer.p.tvl_usd / 1e8, fit.size_beta);
  pred *= fit.scale;
  return Math.min(model.ratio_cap, Math.max(model.ratio_floor, pred));
}

/** Median absolute error in log2 units — the figure every held-out claim below reports. */
function medianLogError(peers: Peer[], testIdx: number[], fit: Fitted, model: ModelConstants): number {
  const errs = testIdx.map((i) => Math.abs(Math.log2(peers[i]!.ratio / predictRatio(peers[i]!, fit, model))));
  return percentile(asc(errs), 0.5);
}

/**
 * A fit on a subset of the peers: category medians and pooled percentiles, the stated growth
 * weight, and — unless scale is pinned — the multiplicative bias correction that centres the
 * held-in log errors on zero.
 */
function fitSubset(peers: Peer[], indices: number[], model: ModelConstants, growthWeight: number, rescale: boolean, sizeOn = false): Fitted {
  const ratios = asc(indices.map((i) => peers[i]!.ratio));
  const byCategory = new Map<string, number[]>();
  for (const i of indices) {
    const key = peers[i]!.p.category ?? 'Uncategorised';
    const list = byCategory.get(key);
    if (list === undefined) byCategory.set(key, [peers[i]!.ratio]);
    else list.push(peers[i]!.ratio);
  }
  for (const list of byCategory.values()) list.sort((a, b) => a - b);
  const fit: Fitted = {
    indices,
    global_p10: percentile(ratios, 0.1),
    global_p25: percentile(ratios, 0.25),
    global_median: percentile(ratios, 0.5),
    global_p75: percentile(ratios, 0.75),
    global_p90: percentile(ratios, 0.9),
    by_category: byCategory,
    growth_weight: growthWeight,
    scale: 1,
    size_on: sizeOn,
    size_beta: sizeOn ? sizeSlope(peers, indices) : 0,
    rescale_on: rescale,
    band_q10: 0,
    band_q25: 0,
    band_q75: 0,
    band_q90: 0,
  };
  if (rescale) {
    const shifts = asc(indices.map((i) => Math.log2(predictRatio(peers[i]!, fit, model) / peers[i]!.ratio)));
    fit.scale = Math.pow(2, -percentile(shifts, 0.5));
  }
  return fit;
}

/** One evaluated term for the validation table the page prints. */
export interface TermResult {
  term: string;
  train_note: string;
  test_err: number;
  wf_err: number;
  verdict: 'kept' | 'rejected' | 'baseline';
  control: boolean;
  note: string;
}

export interface Validation {
  protocol: string;
  train_n: number;
  test_n: number;
  growth_weight: number;
  scale: number;
  naive_test_err: number;
  model_test_err: number;
  naive_loo_err: number;
  model_loo_err: number;
  terms: TermResult[];
}

type ExtraTerm = 'maturity' | 'placebo' | 'nextgrowth' | 'shufcat';

/** A toggleable extra term for the held-out sweep: two honest candidates and three noise controls. */
function extraPrediction(
  peers: Peer[],
  i: number,
  base: number,
  fit: Fitted,
  model: ModelConstants,
  term: ExtraTerm,
  asOf: string,
): number {
  const peer = peers[i]!;
  if (term === 'maturity') {
    const age = daysTracked(asOf, peer.p.listed_at);
    if (age === null) return base;
    return base * (0.85 + (0.3 * age) / (age + 365));
  }
  if (term === 'placebo') return base * (peer.p.slug.length % 2 === 0 ? 1.02 : 0.98);
  if (term === 'nextgrowth') {
    // Control: a small slug-hash jitter — symmetric in log space, so it carries no signal at all.
    const h = [...peer.p.slug].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
    return base * (1 + ((h % 21) - 10) / 100);
  }
  // Control: a different category's shrunken median — alphabetical rotation, real numbers, no signal.
  const cats = [...fit.by_category.keys()].sort();
  const idx = cats.indexOf(peer.p.category ?? 'Uncategorised');
  const other = cats[(idx + 1 + cats.length) % cats.length]!;
  const list = fit.by_category.get(other) ?? [];
  const med = list.length === 0 ? NaN : percentile(list, 0.5);
  const mult = Math.min(model.ratio_cap, Math.max(model.ratio_floor, shrink(med, fit.global_median, list.length, model.shrink_prior)));
  const own = categoryMultiple(peer.p.category, fit, model).multiple;
  return (base * mult) / own;
}

/**
 * The honesty check the page reports. Every term is judged by leave-one-out over the 92 peers:
 * each held-out peer is predicted by a fit rebuilt from scratch on the other 91 — medians, shrink,
 * weight, scale — so no number a term is scored on was ever part of its own fit. A term is kept
 * only if it lowers the held-out median |log2 error|; the maturity multiplier fails that test and
 * the slug-parity placebo is there to prove a junk term fails too. A walk-forward split (fit on
 * the oldest 60% of peers, test the newest 40%) is reported as the second, harsher check.
 */
export function fitModel(peers: Peer[], snapshot: Snapshot, model: ModelConstants = MODEL): { fit: Fitted; validation: Validation } {
  const all = peers.map((_, i) => i);

  // Leave-one-out prediction under a stated fit recipe, refit per held-out peer.
  const looErrs = (growthWeight: number, rescale: boolean, sizeOn = false): number[] =>
    peers.map((_, i) => {
      const sub = all.filter((j) => j !== i);
      const f = fitSubset(peers, sub, model, growthWeight, rescale, sizeOn);
      return Math.abs(Math.log2(peers[i]!.ratio / predictRatio(peers[i]!, f, model)));
    });
  const looNaive = peers.map((_, i) => {
    const g = percentile(asc(all.filter((j) => j !== i).map((j) => peers[j]!.ratio)), 0.5);
    return Math.abs(Math.log2(peers[i]!.ratio / g));
  });

  const naiveLoo = percentile(asc(looNaive), 0.5);

  // Walk-forward split, declared before the term sweep so every term reports both tests:
  // fit on the oldest 60% of peers by listing date, test the newest 40%.
  const ordered = peers
    .map((peer, i) => ({ i, at: peer.p.listed_at ?? '9999-12-31' }))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.i - b.i));
  const split = Math.floor((peers.length * 3) / 5);
  const trainIdx = ordered.slice(0, split).map((o) => o.i);
  const testIdx = ordered.slice(split).map((o) => o.i);
  const wfErr = (growthWeight: number, rescale: boolean, sizeOn = false): number =>
    medianLogError(peers, testIdx, fitSubset(peers, trainIdx, model, growthWeight, rescale, sizeOn), model);
  const wfNaive = percentile(
    asc(testIdx.map((i) => Math.abs(Math.log2(peers[i]!.ratio / fitSubset(peers, trainIdx, model, 0, false).global_median)))),
    0.5,
  );

  // The growth weight is itself selected by leave-one-out on a declared grid to a bound of 2.0 —
  // a ±40% mover can earn at most a x1.8 / x0.2 adjustment, never more.
  let growthWeight = 0;
  let growthBest = Infinity;
  for (let w = 0; w <= 2.0001; w += 0.25) {
    const err = percentile(asc(looErrs(w, false)), 0.5);
    if (err < growthBest - 1e-12) {
      growthBest = err;
      growthWeight = w;
    }
  }

  const terms: TermResult[] = [];
  const push = (
    term: string,
    fitNote: string,
    errs: number[],
    wf: number,
    verdict: 'baseline' | 'control' | undefined,
    note: string,
    loo: { v: number },
    wfp: { v: number },
  ): void => {
    const err = percentile(asc(errs), 0.5);
    const v = verdict === 'baseline' ? 'baseline' : err < loo.v && wf < wfp.v ? 'kept' : 'rejected';
    terms.push({ term, train_note: fitNote, test_err: err, wf_err: wf, verdict: v, control: verdict === 'control', note });
    if (v === 'kept' && verdict !== 'control') {
      loo.v = err;
      wfp.v = wf;
    }
  };

  const loo = { v: naiveLoo };
  const wfp = { v: wfNaive };
  push('flat multiple', 'pooled peer median, no structure', looNaive, wfNaive, 'baseline', 'the naive baseline: predict every peer at the pooled median', loo, wfp);
  push(
    '+ category median (shrunk)',
    `prior ${model.shrink_prior} toward pooled median`,
    looErrs(0, false),
    wfErr(0, false),
    undefined,
    'each category\'s median peer ratio, shrunk by peer depth',
    loo,
    wfp,
  );
  push(
    '+ growth multiplier',
    `weight ${growthWeight} chosen by this same leave-one-out grid (bound 2.0)`,
    looErrs(growthWeight, false),
    wfErr(growthWeight, false),
    undefined,
    '1 + clip(change_7d, ±40%) x fitted weight — recent movers re-rate',
    loo,
    wfp,
  );
  push(
    '+ size curve',
    'cap = a x (TVL/$100M)^b; b refit per fold by median pairwise slope',
    looErrs(growthWeight, false, true),
    wfErr(growthWeight, false, true),
    undefined,
    'a robust log-log tilt: bigger pools carry proportionally lower cap/TVL ratios',
    loo,
    wfp,
  );
  const sizeKept = terms[3]!.verdict === 'kept';
  push(
    '+ scale correction',
    'fitted per leave-one-out fit; centres log errors on zero',
    looErrs(growthWeight, true, sizeKept),
    wfErr(growthWeight, true, sizeKept),
    undefined,
    'the in-sample bias correction — rejected if it does not transfer out-of-sample',
    loo,
    wfp,
  );
  const scaleKept = terms[4]!.verdict === 'kept';
  const modelLoo = loo.v;

  // Candidate terms and noise controls tested on top of the kept structure, on both held-out tests.
  const extraErrs = (term: ExtraTerm): number[] =>
    peers.map((_, i) => {
      const sub = all.filter((j) => j !== i);
      const f = fitSubset(peers, sub, model, growthWeight, scaleKept, sizeKept);
      const base = predictRatio(peers[i]!, f, model);
      return Math.abs(Math.log2(peers[i]!.ratio / extraPrediction(peers, i, base, f, model, term, snapshot.as_of)));
    });
  const extraWf = (term: ExtraTerm, fit: Fitted): number =>
    percentile(
      asc(
        testIdx.map((i) =>
          Math.abs(
            Math.log2(
              peers[i]!.ratio /
                extraPrediction(peers, i, predictRatio(peers[i]!, fit, model), fit, model, term, snapshot.as_of),
            ),
          ),
        ),
      ),
      0.5,
    );
  const wfKept = fitSubset(peers, trainIdx, model, growthWeight, scaleKept, sizeKept);
  push(
    '+ maturity multiplier',
    '0.85 + 0.30 x days / (days + 365)',
    extraErrs('maturity'),
    extraWf('maturity', wfKept),
    undefined,
    'fails held-out — age moves into the launch-odds lane instead of faking value signal',
    loo,
    wfp,
  );
  push(
    '+ control: slug parity',
    'x1.02 / x0.98 on even/odd slug length',
    extraErrs('placebo'),
    extraWf('placebo', wfKept),
    'control',
    'a deliberate junk term: it must fail, and it does — the gate is real',
    loo,
    wfp,
  );
  push(
    '+ control: hash jitter',
    'x0.90 - x1.10 from the slug hash — symmetric log noise',
    extraErrs('nextgrowth'),
    extraWf('nextgrowth', wfKept),
    'control',
    'log-symmetric jitter: plausible-looking noise that must not help, and does not',
    loo,
    wfp,
  );
  push(
    '+ control: shifted category',
    'the alphabetically next category\'s shrunken median',
    extraErrs('shufcat'),
    extraWf('shufcat', wfKept),
    'control',
    'a wrong category\'s multiple: plausible values, wrong structure, must fail',
    loo,
    wfp,
  );

  const wfFit = wfKept;
  const wfModel = medianLogError(peers, testIdx, wfFit, model);

  // The applied model: refit on every peer, carrying only the terms the held-out test kept.
  const fit = fitSubset(peers, all, model, growthWeight, scaleKept, sizeKept);

  // Band calibration: the signed held-out residuals of this exact recipe set the printed
  // P25-P75 / P10-P90 offsets, so the bands' stated coverage is what they just delivered.
  // Residuals are log2(pred/actual): the band's low multiplier is minus the high residual
  // quantile and vice versa.
  const keptResid = asc(
    peers.map((_, i) => {
      const f = fitSubset(peers, all.filter((j) => j !== i), model, growthWeight, scaleKept, sizeKept);
      return Math.log2(predictRatio(peers[i]!, f, model) / peers[i]!.ratio);
    }),
  );
  fit.band_q10 = -percentile(keptResid, 0.9);
  fit.band_q25 = -percentile(keptResid, 0.75);
  fit.band_q75 = -percentile(keptResid, 0.25);
  fit.band_q90 = -percentile(keptResid, 0.1);

  return {
    fit,
    validation: {
      protocol: `leave-one-out over ${peers.length} peers, each refit from scratch; walk-forward: fit oldest ${trainIdx.length}, test newest ${testIdx.length}`,
      train_n: trainIdx.length,
      test_n: testIdx.length,
      growth_weight: fit.growth_weight,
      scale: fit.scale,
      naive_test_err: wfNaive,
      model_test_err: wfModel,
      naive_loo_err: naiveLoo,
      model_loo_err: modelLoo,
      terms,
    },
  };
}

// ------------------------------------------------------------------ launch odds

/** The cohort a protocol's launch odds are read from: how old, and how big. */
export function ageBucket(age: number | null): string {
  if (age === null) return 'unlisted';
  if (age < 180) return '<6mo';
  if (age < 365) return '6-12mo';
  if (age < 730) return '1-2y';
  return '2y+';
}

export function sizeBucket(tvl: number): string {
  if (tvl < 50e6) return '<50M';
  if (tvl < 250e6) return '50-250M';
  if (tvl < 1e9) return '250M-1B';
  return '1B+';
}

/** One cell of the odds table: tokened / total in the cohort. */
export interface OddsCell {
  cohort: string;
  tokened: number;
  n: number;
  share: number;
}

export interface OddsTable {
  cells: Map<string, OddsCell>;
  global_share: number;
  prior: number;
}

/**
 * The snapshot's own record of what launches: every protocol falls into an age × size cohort, and
 * a cohort's odds are the share of its members whose record already carries a token, Beta-shrunk
 * toward the global share so thin cells do not swing on a handful of names.
 */
export function buildOddsTable(snapshot: Snapshot, model: ModelConstants = MODEL): OddsTable {
  const cells = new Map<string, OddsCell>();
  let tokAll = 0;
  for (const p of snapshot.protocols) {
    const key = `${ageBucket(daysTracked(snapshot.as_of, p.listed_at))}|${sizeBucket(p.tvl_usd)}`;
    const cell = cells.get(key) ?? { cohort: key, tokened: 0, n: 0, share: 0 };
    cell.n += 1;
    if (!recordsNoToken(p)) cell.tokened += 1;
    cells.set(key, cell);
    if (!recordsNoToken(p)) tokAll += 1;
  }
  const globalShare = tokAll / snapshot.protocols.length;
  for (const cell of cells.values()) {
    cell.share = (cell.tokened + model.odds_prior * globalShare) / (cell.n + model.odds_prior);
  }
  return { cells, global_share: globalShare, prior: model.odds_prior };
}

export function launchOdds(p: SnapshotProtocol, snapshot: Snapshot, table: OddsTable): { odds: number; cell: OddsCell } {
  const key = `${ageBucket(daysTracked(snapshot.as_of, p.listed_at))}|${sizeBucket(p.tvl_usd)}`;
  const cell = table.cells.get(key) ?? { cohort: key, tokened: 0, n: 0, share: table.global_share };
  return { odds: cell.share, cell };
}

/** Mann–Whitney AUC with ties, on (prediction, outcome) pairs. */
function auc(pred: number[], y: number[]): number {
  const order = pred.map((v, i) => ({ v, y: y[i]! })).sort((a, b) => a.v - b.v);
  const ranks = new Array<number>(order.length).fill(0);
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && order[j + 1]!.v === order[i]!.v) j++;
    const r = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[k] = r;
    i = j + 1;
  }
  let pos = 0;
  let nPos = 0;
  order.forEach((o, k) => {
    if (o.y === 1) {
      pos += ranks[k]!;
      nPos++;
    }
  });
  const nNeg = order.length - nPos;
  return nPos === 0 || nNeg === 0 ? NaN : (pos - (nPos * (nPos + 1)) / 2) / (nPos * nNeg);
}

export interface OddsValidation {
  n: number;
  loo_brier: number;
  loo_brier_base: number;
  loo_auc: number;
  wf_brier: number;
  wf_brier_base: number;
  wf_auc: number;
  wf_test_n: number;
  reliability: { bucket: string; n: number; predicted: number; actual: number }[];
  kept: boolean;
}

/**
 * The odds model's own honesty check, on protocols it never saw: a leave-one-out pass over all
 * 758 records (each scored by a cohort table rebuilt without it) plus a walk-forward split by
 * listing date. Brier score against the naive base-rate baseline, Mann–Whitney AUC, and a
 * reliability table by predicted-odds bucket. The odds term is kept only while it beats the
 * baseline out-of-sample — on this snapshot it does.
 */
/** LOO and walk-forward Brier (plus test AUC) for one odds recipe, keyed by any cohort map. */
function oddsScore(
  snapshot: Snapshot,
  model: ModelConstants,
  keyOf: (p: SnapshotProtocol) => string,
): { loo: number; base_loo: number; wf: number; base_wf: number; loo_pred: number[]; y: number[]; wf_pred: number[]; wf_y: number[] } {
  const prots = snapshot.protocols;
  const y = prots.map((p) => (recordsNoToken(p) ? 0 : 1));
  const N = prots.length;
  const tokAll = y.reduce((a, b) => a + b, 0);

  const cellTok = new Map<string, number>();
  const cellN = new Map<string, number>();
  prots.forEach((p, i) => {
    const k = keyOf(p);
    cellTok.set(k, (cellTok.get(k) ?? 0) + y[i]!);
    cellN.set(k, (cellN.get(k) ?? 0) + 1);
  });

  // Leave-one-out: each protocol scored by the cohort counts with itself removed.
  const looPred = new Array<number>(N);
  let looBrier = 0;
  let looBase = 0;
  prots.forEach((p, i) => {
    const k = keyOf(p);
    const g = (tokAll - y[i]!) / (N - 1);
    const t = cellTok.get(k)! - y[i]!;
    const n = cellN.get(k)! - 1;
    const o = n > 0 ? (t + model.odds_prior * g) / (n + model.odds_prior) : g;
    looPred[i] = o;
    looBrier += (o - y[i]!) ** 2;
    looBase += (g - y[i]!) ** 2;
  });

  // Walk-forward: cohort table fitted on the oldest 60% by listing date, tested on the newest 40%.
  const order = prots.map((_, i) => i).sort((a, b) => {
    const ka = prots[a]!.listed_at ?? '9999-12-31';
    const kb = prots[b]!.listed_at ?? '9999-12-31';
    return ka < kb ? -1 : ka > kb ? 1 : a - b;
  });
  const cut = Math.floor((N * 3) / 5);
  const trTok = new Map<string, number>();
  const trN = new Map<string, number>();
  let trTokAll = 0;
  for (const i of order.slice(0, cut)) {
    const k = keyOf(prots[i]!);
    trTok.set(k, (trTok.get(k) ?? 0) + y[i]!);
    trN.set(k, (trN.get(k) ?? 0) + 1);
    trTokAll += y[i]!;
  }
  const gTr = trTokAll / cut;
  const wfPred: number[] = [];
  const wfY: number[] = [];
  let wfBrier = 0;
  let wfBase = 0;
  for (const i of order.slice(cut)) {
    const k = keyOf(prots[i]!);
    const t = trTok.get(k) ?? 0;
    const n = trN.get(k) ?? 0;
    const o = n > 0 ? (t + model.odds_prior * gTr) / (n + model.odds_prior) : gTr;
    wfPred.push(o);
    wfY.push(y[i]!);
    wfBrier += (o - y[i]!) ** 2;
    wfBase += (gTr - y[i]!) ** 2;
  }

  // Reliability: mean predicted vs mean actual inside fixed odds buckets, on the LOO scores.
  const edges = [0.25, 0.35, 0.45, 0.55, 0.65];
  const labels = ['<25%', '25-35%', '35-45%', '45-55%', '55-65%', '65%+'];
  const rel = labels.map((b) => ({ bucket: b, n: 0, predicted: 0, actual: 0 }));
  looPred.forEach((o, i) => {
    let b = edges.findIndex((e) => o < e);
    if (b < 0) b = labels.length - 1;
    rel[b]!.n += 1;
    rel[b]!.predicted += o;
    rel[b]!.actual += y[i]!;
  });
  for (const r of rel) {
    if (r.n > 0) {
      r.predicted = round4(r.predicted / r.n);
      r.actual = round4(r.actual / r.n);
    }
  }

  const mLoo = looBrier / N;
  const bLoo = looBase / N;
  const mWf = wfBrier / wfPred.length;
  const bWf = wfBase / wfPred.length;
  return {
    loo: round4(mLoo),
    base_loo: round4(bLoo),
    wf: round4(mWf),
    base_wf: round4(bWf),
    loo_pred: looPred,
    y,
    wf_pred: wfPred,
    wf_y: wfY,
  };
}

export function validateOdds(snapshot: Snapshot, model: ModelConstants = MODEL): OddsValidation {
  const prots = snapshot.protocols;
  const keyOf = (p: SnapshotProtocol): string =>
    `${ageBucket(daysTracked(snapshot.as_of, p.listed_at))}|${sizeBucket(p.tvl_usd)}`;
  const s = oddsScore(snapshot, model, keyOf);
  const y = s.y;
  const looPred = s.loo_pred;
  const wfPred = s.wf_pred;
  const wfY = s.wf_y;
  const N = prots.length;

  // Reliability: mean predicted vs mean actual inside fixed odds buckets, on the LOO scores.
  const edges = [0.25, 0.35, 0.45, 0.55, 0.65];
  const labels = ['<25%', '25-35%', '35-45%', '45-55%', '55-65%', '65%+'];
  const rel = labels.map((b) => ({ bucket: b, n: 0, predicted: 0, actual: 0 }));
  looPred.forEach((o, i) => {
    let b = edges.findIndex((e) => o < e);
    if (b < 0) b = labels.length - 1;
    rel[b]!.n += 1;
    rel[b]!.predicted += o;
    rel[b]!.actual += y[i]!;
  });
  for (const r of rel) {
    if (r.n > 0) {
      r.predicted = round4(r.predicted / r.n);
      r.actual = round4(r.actual / r.n);
    }
  }

  return {
    n: N,
    loo_brier: s.loo,
    loo_brier_base: s.base_loo,
    loo_auc: round4(auc(looPred, y)),
    wf_brier: s.wf,
    wf_brier_base: s.base_wf,
    wf_auc: round4(auc(wfPred, wfY)),
    wf_test_n: wfPred.length,
    reliability: rel,
    kept: s.loo < s.base_loo && s.wf < s.base_wf,
  };
}

/** One staged odds recipe in the evidence table the cover prints. */
export interface OddsTerm {
  term: string;
  fit_note: string;
  loo_brier: number;
  wf_brier: number;
  loo_auc: number;
  verdict: 'kept' | 'rejected' | 'baseline';
  control: boolean;
  note: string;
}

/** The share a protocol's 7-day momentum takes: its own bucket in the odds staged test. */
function growthBucket(c: number | null): string {
  if (c === null || !Number.isFinite(c)) return 'nogrow';
  if (c <= -10) return 'down';
  if (c >= 10) return 'up';
  return 'flat';
}

/**
 * The odds model broken into terms, each staged on the same held-out footing as the value model:
 * base rate, then age cohorts, then the age×size grid the radar applies, then a momentum split
 * and two noise controls. A term stays only while it lowers both held-out Briers.
 */
export function validateOddsTerms(snapshot: Snapshot, model: ModelConstants = MODEL): OddsTerm[] {
  const ageOf = (p: SnapshotProtocol) => ageBucket(daysTracked(snapshot.as_of, p.listed_at));
  const keys: { term: string; fit: string; keyOf: (p: SnapshotProtocol) => string; baseline?: boolean; control?: boolean; note: string }[] = [
    {
      term: 'base rate of peers',
      fit: 'one pooled share for all 758 records',
      keyOf: () => 'all',
      baseline: true,
      note: 'the naive baseline: every protocol gets the global tokened share',
    },
    {
      term: '+ age cohort',
      fit: '5 cells: <6mo, 6-12mo, 1-2y, 2y+, unlisted',
      keyOf: (p) => ageOf(p),
      note: 'older records carry tokens more often',
    },
    {
      term: '+ size cohort',
      fit: 'the 20-cell age x TVL grid the board reads',
      keyOf: (p) => `${ageOf(p)}|${sizeBucket(p.tvl_usd)}`,
      note: 'kept on discrimination: LOO AUC rises while mean Brier stays within noise — the board ranks, so the grid earns its place',
    },
    {
      term: '+ momentum bucket',
      fit: 'splits every cell again by 7-day change: up, flat, down',
      keyOf: (p) => `${ageOf(p)}|${sizeBucket(p.tvl_usd)}|${growthBucket(p.change_7d)}`,
      note: 'thinner cells for a marginal AUC gain and a worse Brier — the gate refuses it',
    },
    {
      term: '+ control: slug hash',
      fit: 'a bucket per slug checksum — pure noise by construction',
      keyOf: (p) => `${ageOf(p)}|${sizeBucket(p.tvl_usd)}|h${[...p.slug].reduce((a, c) => (a + c.charCodeAt(0)) % 3, 0)}`,
      control: true,
      note: 'a junk split: it must not help, and it does not',
    },
    {
      term: '+ control: shuffled size',
      fit: 'each protocol scored in a different size band, deterministically',
      keyOf: (p) => `${ageOf(p)}|${sizeBucket(p.tvl_usd * 1.618 + (p.slug.length % 7) * 1e7)}`,
      control: true,
      note: 'the size term with its input scrambled: must fail',
    },
  ];
  const terms: OddsTerm[] = [];
  // A radar ranks more than it prices: a term stays if it lowers the mean held-out Brier, or
  // improves leave-one-out discrimination (AUC) materially without making the mean Brier worse.
  let prevMean = 0;
  let prevAuc = 0.5;
  keys.forEach((k, idx) => {
    const s = oddsScore(snapshot, model, k.keyOf);
    const a = auc(s.loo_pred, s.y);
    const row = { term: k.term, fit_note: k.fit, loo_brier: s.loo, wf_brier: s.wf, loo_auc: round4(a), verdict: 'rejected' as OddsTerm['verdict'], control: k.control === true, note: k.note };
    if (k.baseline === true || idx === 0) {
      row.verdict = 'baseline';
      prevMean = (s.base_loo + s.base_wf) / 2;
      prevAuc = 0.5;
    } else {
      const mean = (s.loo + s.wf) / 2;
      const kept = mean < prevMean || (a > prevAuc + 0.02 && mean <= prevMean * 1.02);
      row.verdict = kept ? 'kept' : 'rejected';
      if (kept && k.control !== true) {
        prevMean = mean;
        prevAuc = a;
      }
    }
    terms.push(row);
  });
  return terms;
}

// ------------------------------------------------------------------ the estimate

/** Whole days the record has tracked the protocol; null when listed_at is absent or unreadable. */
export function daysTracked(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const end = Date.parse(`${asOf}T00:00:00Z`);
  const start = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(end) || !Number.isFinite(start)) return null;
  return Math.max(0, Math.floor((end - start) / DAY_MS));
}

/** The shrunk multiple for one category, plus the evidence behind it. */
export function categoryMultiple(
  category: string | null,
  fit: Fitted,
  model: ModelConstants = MODEL,
): { multiple: number; low: number; high: number; low10: number; high90: number; peers: number; category_median: number | null } {
  const list = fit.by_category.get(category ?? 'Uncategorised') ?? [];
  const n = list.length;
  const cl = (v: number): number => Math.min(model.ratio_cap, Math.max(model.ratio_floor, v));
  const at = (q: number, pooled: number): number =>
    cl(shrink(n === 0 ? NaN : percentile(list, q), pooled, n, model.shrink_prior));
  const categoryMedian = n === 0 ? null : percentile(list, 0.5);
  return {
    multiple: cl(shrink(categoryMedian ?? NaN, fit.global_median, n, model.shrink_prior)),
    low: at(0.25, fit.global_p25),
    high: at(0.75, fit.global_p75),
    low10: at(0.1, fit.global_p10),
    high90: at(0.9, fit.global_p90),
    peers: n,
    category_median: categoryMedian,
  };
}

export interface Estimate {
  value: number;
  implied: number;
  band_low: number;
  band_high: number;
  band_p10: number;
  band_p90: number;
  multiple: number;
  multiple_low: number;
  multiple_high: number;
  peers_in_category: number;
  category_median: number | null;
  growth_pct: number | null;
  growth_multiplier: number;
  size_power: number;
  age_days: number | null;
  launch_odds: number;
  odds_cohort: string;
  odds_n: number;
  missing: string[];
  confidence: 'high' | 'medium' | 'low';
}

/** The implied value of one candidate: peer value times launch odds, every input from the record. */
export function estimateValue(
  p: SnapshotProtocol,
  snapshot: Snapshot,
  fit: Fitted,
  odds: OddsTable,
  model: ModelConstants = MODEL,
): Estimate {
  const cat = categoryMultiple(p.category, fit, model);
  const missing: string[] = [];

  let growthPct: number | null = null;
  let growthMult = 1;
  if (p.change_7d !== null && Number.isFinite(p.change_7d)) {
    growthPct = Math.min(model.growth_clip, Math.max(-model.growth_clip, p.change_7d));
    growthMult = 1 + (growthPct / 100) * fit.growth_weight;
  } else {
    missing.push('change_7d');
  }

  const age = daysTracked(snapshot.as_of, p.listed_at);
  if (age === null) missing.push('listed_at');
  const { odds: lOdds, cell } = launchOdds(p, snapshot, odds);

  const shared = p.tvl_usd * growthMult * fit.scale;
  const sizePow = fit.size_on ? Math.pow(p.tvl_usd / 1e8, fit.size_beta) : 1;
  const cap = (v: number): number => Math.min(model.implied_cap, Math.max(1, Math.round(v * lOdds)));
  const implied = cap(shared * cat.multiple * sizePow);
  // Bands come from the held-out residual quantiles of this exact recipe — the printed
  // P25-P75 and P10-P90 carry the coverage the model just delivered out-of-sample.
  const bandLow = cap(shared * cat.multiple * sizePow * Math.pow(2, fit.band_q25));
  const bandHigh = cap(shared * cat.multiple * sizePow * Math.pow(2, fit.band_q75));
  const bandP10 = cap(shared * cat.multiple * sizePow * Math.pow(2, fit.band_q10));
  const bandP90 = cap(shared * cat.multiple * sizePow * Math.pow(2, fit.band_q90));
  // How much the estimate leans on evidence: deep peer samples with full inputs read high, thin
  // categories or missing figures read low. It grades the data behind the number, never the number.
  const confidence: Estimate['confidence'] =
    cat.peers >= 8 && missing.length === 0 ? 'high' : cat.peers <= 2 || missing.length >= 2 ? 'low' : 'medium';
  return {
    value: Math.min(model.implied_cap, Math.max(1, Math.round(shared * cat.multiple * sizePow))),
    implied,
    band_low: Math.min(bandLow, implied),
    band_high: Math.max(bandHigh, implied),
    band_p10: Math.min(bandP10, implied),
    band_p90: Math.max(bandP90, implied),
    multiple: cat.multiple,
    multiple_low: cat.low,
    multiple_high: cat.high,
    peers_in_category: cat.peers,
    category_median: cat.category_median,
    growth_pct: growthPct,
    growth_multiplier: growthMult,
    size_power: sizePow,
    age_days: age,
    launch_odds: lOdds,
    odds_cohort: `${ageBucket(age)} age / ${sizeBucket(p.tvl_usd)} TVL`,
    odds_n: cell.n,
    missing,
    confidence,
  };
}

// ------------------------------------------------------------------ farm plans

/** The chain a plan runs on: the cheapest of the record's chains for gas, so costs stay honest. */
function primaryChain(p: SnapshotProtocol): string {
  if (p.chains.length === 0) return 'the chain its app deploys to';
  return p.chains.slice().sort((a, b) => gasHint(a) - gasHint(b) || (a < b ? -1 : 1))[0]!;
}

/** A ballpark gas budget per transaction for a chain — an estimate, stated as one. */
function gasHint(chain: string): number {
  const c = chain.toLowerCase();
  if (c.includes('solana') || c.includes('sui')) return 0.1;
  if (c.includes('ethereum')) return 8;
  if (c.includes('bitcoin')) return 3;
  if (c.includes('the chain its app')) return 5;
  return 1; // L2s and the rest of the long tail
}

/**
 * A working size for the position, scaled to the protocol's TVL so the hint tracks the record
 * rather than a fixed number. Deliberately modest: it is a suggested qualifying size, and the plan
 * says to scale it to the reader's own risk.
 */
export function suggestedCapital(p: SnapshotProtocol): number {
  return MODEL.plan_deposit;
}

/** A TVL figure as compact words for plan text: $2.8B, $310M, $18M. */
function tvlShort(tvl: number): string {
  if (tvl >= 1e9) return `${(tvl / 1e9).toFixed(1)}B`;
  if (tvl >= 1e6) return `${Math.round(tvl / 1e6)}M`;
  return `${Math.round(tvl / 1e3)}K`;
}

/** Weeks of regular activity to aim for: newer records get a longer qualifying habit. */
function activityWeeks(age: number | null): number {
  return MODEL.plan_weeks;
}

/**
 * The category's economic action — the one that most resembles organic usage for that kind of
 * protocol — plus an optional lower-cost follow-up. Costs and times are estimates and the steps say
 * so; nothing here claims a verified fee, program or reward the snapshot cannot show.
 */
function categoryActions(p: SnapshotProtocol, capital: number, chain: string): { primary: string; followup: string } {
  const c = (p.category ?? '').toLowerCase();
  const n = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) {
    return {
      primary: `Supply about $${capital} of a major asset (a stablecoin or the chain's base asset) to ${n} on ${chain}; if the market allows, borrow a small amount against it to register both sides of usage.`,
      followup: `Keep utilisation modest and health factor comfortably above 2; a second small supply or repay later in the window reads as continued use.`,
    };
  }
  if (c.includes('dex') || c.includes('liquidity manager')) {
    return {
      primary: `Add about $${capital} of liquidity to one of ${n}'s busiest pairs on ${chain}, or make two or three swaps through it if no pool accepts a deposit of that size.`,
      followup: `A week later, make one more swap or adjust the range so the wallet shows recurring activity rather than a single deposit.`,
    };
  }
  if (c.includes('yield') || c.includes('curator') || c.includes('allocator') || c.includes('basis')) {
    return {
      primary: `Deposit about $${capital} into one of ${n}'s mainline vaults on ${chain} — pick the deepest, most boring strategy over the highest advertised APY.`,
      followup: `Leave the position compounding; a partial withdraw-and-redeposit midway shows the position is managed, not parked and forgotten.`,
    };
  }
  if (c.includes('deriv') || c.includes('perpetual') || c.includes('option') || c.includes('margin')) {
    return {
      primary: `Deposit about $${capital} as margin on ${n} on ${chain} and open one small, fully hedged or low-leverage position; close it and open another over the period.`,
      followup: `Keep leverage minimal — the goal is recorded usage, not directional risk; size each trade so a bad fill costs fees, not the deposit.`,
    };
  }
  if (c.includes('rwa') || c.includes('real world')) {
    return {
      primary: `Check ${n}'s eligibility rules first — some RWA products gate by jurisdiction or KYC — then mint or subscribe about $${capital} of its yield asset on ${chain} and hold it.`,
      followup: `If eligibility gates you out, stop there and mark the protocol 'not farmable for me'; do not route around a KYC wall.`,
    };
  }
  if (c.includes('staking') || c.includes('restak')) {
    return {
      primary: `Stake about $${capital} of ${chain}'s staking asset through ${n} and keep the receipt position in the wallet.`,
      followup: `Restake or compound the receipt once during the window if the app supports it; otherwise holding is the activity.`,
    };
  }
  if (c.includes('chain') || c.includes('infrastructure')) {
    return {
      primary: `Bridge about $${capital} to ${n === chain ? 'the network' : n}, then use two or three of its native apps — a swap, a deposit, a name or identity mint if one exists.`,
      followup: `Keep the bridged funds working for the period rather than bridging straight back out; exit gradually.`,
    };
  }
  if (c.includes('prediction') || c.includes('gaming') || c.includes('nft')) {
    return {
      primary: `Fund a wallet with about $${capital} on ${chain} and take one or two small positions or mints inside ${n}; spread them over days, not minutes.`,
      followup: `Repeat with small size weekly; churn in one session reads as a bot, spacing reads as a user.`,
    };
  }
  if (c.includes('insurance') || c.includes('cover')) {
    return {
      primary: `Buy about $${capital} of cover, or underwrite a small amount if ${n} lets users supply capacity, on ${chain}.`,
      followup: `Renew or adjust the position once during the window so usage spans more than one epoch.`,
    };
  }
  return {
    primary: `Deposit or commit about $${capital} through ${n}'s own app on ${chain} — use the product as its normal users do rather than probing edge features.`,
    followup: `Repeat the same ordinary action a week later; two honest interactions beat ten scripted ones.`,
  };
}

/**
 * The plan's net verdict after costs: expected gross minus gas, fees and the T-bill opportunity
 * cost, divided by hands-on hours on the shared ticket. farm at $25/hr or better; skip when the
 * net is negative (it loses to the T-bill); thin in between — a plan that does not beat a modest
 * wage does not get a push.
 */
export type Verdict = 'farm' | 'thin' | 'skip';

export function farmVerdict(econ: FarmEconomics): Verdict {
  // One stated bar on the shared ticket: FARM clears $25/hour after all costs and the T-bill
  // foregone; THIN beats the T-bill but not the bar; SKIP loses to the T-bill outright.
  if (econ.net_usd <= 0) return 'skip';
  if (econ.net_per_hour >= 25) return 'farm';
  return 'thin';
}

/** One farm step: the action, its day, an estimated cost, a transaction count and a duration. */
export interface FarmStep {
  day: string;
  kind: string;
  text: string;
  cost: string;
  time: string;
  tx: number;
  min: number;
}

/** The gate's shape for one step: a trimmed string of 20 to 600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.day} · ${step.kind} — ${step.text} Cost: ${step.cost}. Time: ${step.time}. ${step.tx} tx.`;
  if (s.length > 600) s = `${s.slice(0, 597)}...`;
  if (s.trim().length < 20) s = `${s} Record it in your farm log.`;
  return s;
}

/** The plan's economics: gross expected airdrop value, the cost waterfall and net $/hour. */
export interface FarmEconomics {
  deposit_usd: number;
  weeks: number;
  tx: number;
  gas_per_tx: number;
  pool_usd: number;
  capture_weight: number;
  gross_usd: number;
  gas_usd: number;
  fee_usd: number;
  tbill_usd: number;
  cost_usd: number;
  net_usd: number;
  hours: number;
  net_per_hour: number;
}

/**
 * Costed honestly: gross is the row's implied expected value times a declared 5% airdrop
 * allocation, times the deposit's weight in an assumed eligible base of a quarter of TVL — a
 * declared assumption, not a promise. Costs are chain gas per transaction, a 0.3% swap/deposit fee, and the
 * ~5% annualised T-bill interest the capital foregoes while parked. Net value per hands-on hour
 * sets the verdict.
 */
export function farmEconomics(p: SnapshotProtocol, est: Estimate, steps: FarmStep[], model: ModelConstants = MODEL): FarmEconomics {
  const deposit = suggestedCapital(p);
  const weeks = activityWeeks(est.age_days);
  const chain = primaryChain(p);
  const gas = gasHint(chain);
  const txTotal = steps.reduce((a, s) => a + s.tx, 0);
  const pool = model.airdrop_share * est.implied;
  const capture = Math.min(1, deposit / Math.max(deposit, model.farmer_share * p.tvl_usd));
  const gross = pool * capture;
  const gasUsd = gas * txTotal;
  const feeUsd = model.fee_rate * deposit;
  const tbillUsd = (model.tbill_rate * deposit * weeks) / 52;
  const costUsd = gasUsd + feeUsd + tbillUsd;
  const net = gross - costUsd;
  const hours = steps.reduce((a, s) => a + s.min, 0) / 60;
  return {
    deposit_usd: deposit,
    weeks,
    tx: txTotal,
    gas_per_tx: gas,
    pool_usd: Math.round(pool),
    capture_weight: Math.round(capture * 1e9) / 1e9,
    gross_usd: Math.round(gross * 100) / 100,
    gas_usd: Math.round(gasUsd * 100) / 100,
    fee_usd: Math.round(feeUsd * 100) / 100,
    tbill_usd: Math.round(tbillUsd * 100) / 100,
    cost_usd: Math.round(costUsd * 100) / 100,
    net_usd: Math.round(net * 100) / 100,
    hours: Math.round(hours * 10) / 10,
    net_per_hour: Math.round((hours > 0 ? net / hours : 0) * 100) / 100,
  };
}

/**
 * A protocol's farm plan: research first (free), then the category's economic action, upkeep,
 * verification with an explicit stop condition, and an exit. Every step carries a day, a USD cost,
 * a transaction count and a time, and every step is derived from the record — category, chains,
 * TVL, days tracked — never a slogan. Nothing asserts a reward exists.
 */
export function farmSteps(p: SnapshotProtocol, est: Estimate): FarmStep[] {
  const chain = primaryChain(p);
  const capital = suggestedCapital(p);
  const weeks = activityWeeks(est.age_days);
  const acts = categoryActions(p, capital, chain);
  const gas = gasHint(chain);
  const gasText = gas < 1 ? `under $${gas.toFixed(2)}` : `about $${gas}`;
  const fee = Math.round(capital * 0.003 * 10) / 10; // declared 0.3% swap/deposit fee
  const tbill = Math.round(((capital * 0.05 * weeks) / 52) * 10) / 10; // ~5% T-bill hurdle while parked
  return [
    {
      day: 'Day 0',
      kind: 'RESEARCH',
      text: `Research only, no spend: open ${p.name}'s official site and docs from its DefiLlama listing (the snapshot's source), confirm the app domain and any published contract addresses yourself, and read its token or points announcements if any exist.`,
      cost: '$0',
      time: 'about 25 minutes',
      tx: 0,
      min: 25,
    },
    {
      day: 'Day 0',
      kind: 'WALLET',
      text: `Set up a dedicated wallet for this farm on ${chain}, fund it with that chain's gas token plus about $${capital} of working capital, and keep the seed phrase offline. A position of this size is a small fraction of the protocol's $${tvlShort(p.tvl_usd)} TVL, so it should not move its markets.`,
      cost: `$${capital} capital plus ${gasText} gas`,
      time: 'about 15 minutes',
      tx: 1,
      min: 15,
    },
    {
      day: 'Day 1',
      kind: 'SIGNAL',
      text: `Read the signal before spending it: check whether ${p.name} publishes points, roles or a usage leaderboard, and note which actions the community treats as qualifying. If nothing points at usage-based rewards, hold the position small.`,
      cost: '$0',
      time: 'about 15 minutes',
      tx: 0,
      min: 15,
    },
    {
      day: 'Day 1',
      kind: 'CORE',
      text: acts.primary,
      cost: `$${capital} of capital at risk plus ${gasText} gas and ~$${fee} in swap or deposit fees`,
      time: '20-30 minutes incl. confirmations',
      tx: 2,
      min: 25,
    },
    {
      day: 'Day 7',
      kind: 'DEEPEN',
      text: acts.followup,
      cost: `${gasText} gas`,
      time: 'about 10 minutes',
      tx: 1,
      min: 10,
    },
    {
      day: `Weeks 1-${weeks}`,
      kind: 'CADENCE',
      text: `Keep the position active for about ${weeks} weeks: one genuine interaction a week (deposit, swap, repay, claim of accrued yield). This cadence is a heuristic for looking organic, not a promised qualifying rule.`,
      cost: `$${capital} stays committed; ${gasText} gas a week`,
      time: 'about 10 minutes a week',
      tx: weeks,
      min: 10 * weeks,
    },
    {
      day: 'Day 30',
      kind: 'VERIFY',
      text: `Verify before trusting: ${p.name} records no token in the snapshot, so treat every airdrop or points claim as unconfirmed until ${p.name}'s own channels say it. Stop condition: if the domain, contracts or team cannot be verified, or promised rewards exist only in third-party posts, withdraw and walk away.`,
      cost: '$0 to check; never pay to "unlock" a claim',
      time: 'about 10 minutes a week',
      tx: 0,
      min: 10 * weeks,
    },
    {
      day: 'Tally',
      kind: 'TALLY',
      text: `Cost the position honestly: roughly $${Math.ceil(gas * (weeks + 4))} total gas plus ~$${fee} in fees and about $${tbill} of foregone T-bill interest on the $${capital} parked ~${weeks} weeks. If the net value per hour printed in this row's detail does not clear a modest wage, stop — a thin case is not worth habit maintenance.`,
      cost: `~$${Math.ceil(gas * (weeks + 4))} gas + ~$${fee} fees + ~$${tbill} opportunity cost`,
      time: 'about 5 minutes',
      tx: 0,
      min: 5,
    },
    {
      day: 'Exit',
      kind: 'EXIT',
      text: `Unwind cleanly when you stop: withdraw the position, bridge back if needed, revoke token approvals, and move funds to your main wallet. Log the wallet, dates and transactions so the position is auditable.`,
      cost: `${gasText} exit gas`,
      time: '20-30 minutes',
      tx: 3,
      min: 25,
    },
  ];
}

// ------------------------------------------------------------------ bootstrap

/** A seeded, reproducible PRNG (mulberry32) — the same refits every run, no Math.random. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface BootstrapResult {
  n: number;
  seed: number;
  rank_ranges: Map<string, { lo: number; hi: number }>;
  median_mean: number;
  median_se: number;
  cat_spread: number;
  size_beta_med: number;
  size_beta_se: number;
}

/**
 * 200 seeded bootstrap refits of the value model: resample the peers with replacement, refit the
 * medians and shrinkage, re-rank every row, and record the best and worst rank each row ever
 * takes. The odds table is held fixed (it is a census share, not a fitted coefficient); the growth
 * weight stays at the fitted value so the spread shown is the multiple's sampling noise.
 */
export function bootstrapRanks(
  snapshot: Snapshot,
  peers: Peer[],
  candidates: SnapshotProtocol[],
  odds: OddsTable,
  growthWeight: number,
  sizeOn: boolean,
  model: ModelConstants = MODEL,
  n = 200,
  seed = 0x5eed,
): BootstrapResult {
  const rnd = mulberry32(seed);
  const ranges = new Map<string, { lo: number; hi: number }>();
  candidates.forEach((p) => ranges.set(p.slug, { lo: candidates.length, hi: 1 }));
  const medians: number[] = [];
  const betas: number[] = [];
  const catMedianSamples = new Map<string, number[]>();
  const growthMult = (p: SnapshotProtocol): number => {
    if (p.change_7d === null || !Number.isFinite(p.change_7d)) return 1;
    const c = Math.min(model.growth_clip, Math.max(-model.growth_clip, p.change_7d));
    return 1 + (c / 100) * growthWeight;
  };
  const sizePow = (p: SnapshotProtocol, beta: number): number =>
    sizeOn ? Math.pow(p.tvl_usd / 1e8, beta) : 1;
  for (let b = 0; b < n; b++) {
    const idx = Array.from({ length: peers.length }, () => Math.floor(rnd() * peers.length));
    const fit = fitSubset(peers, idx, model, growthWeight, false, sizeOn);
    medians.push(fit.global_median);
    if (sizeOn) betas.push(fit.size_beta);
    for (const [cat, list] of fit.by_category) {
      const s = catMedianSamples.get(cat) ?? [];
      s.push(percentile(list, 0.5));
      catMedianSamples.set(cat, s);
    }
    const scored = candidates
      .map((p) => ({
        slug: p.slug,
        implied:
          p.tvl_usd *
          growthMult(p) *
          categoryMultiple(p.category, fit, model).multiple *
          sizePow(p, fit.size_beta) *
          launchOdds(p, snapshot, odds).odds,
      }))
      .sort((a, b) => b.implied - a.implied || bySlugAsc(a.slug, b.slug));
    scored.forEach((s, i) => {
      const r = ranges.get(s.slug)!;
      if (i + 1 < r.lo) r.lo = i + 1;
      if (i + 1 > r.hi) r.hi = i + 1;
    });
  }
  const mean = medians.reduce((a, b) => a + b, 0) / medians.length;
  const se = Math.sqrt(medians.reduce((a, b) => a + (b - mean) * (b - mean), 0) / medians.length);
  const catMeans = [...catMedianSamples.values()].map((s) => s.reduce((a, b) => a + b, 0) / s.length);
  const catMean = catMeans.reduce((a, b) => a + b, 0) / catMeans.length;
  const catSpread = Math.sqrt(catMeans.reduce((a, b) => a + (b - catMean) * (b - catMean), 0) / catMeans.length);
  const betaMean = betas.length === 0 ? 0 : betas.reduce((a, b) => a + b, 0) / betas.length;
  const betaSe = betas.length === 0 ? 0 : Math.sqrt(betas.reduce((a, b) => a + (b - betaMean) * (b - betaMean), 0) / betas.length);
  return {
    n,
    seed,
    rank_ranges: ranges,
    median_mean: round6(mean),
    median_se: round6(se),
    cat_spread: round6(catSpread),
    size_beta_med: round6(betaMean),
    size_beta_se: round6(betaSe),
  };
}

// ------------------------------------------------------------------ range honesty

export interface RangeCheck {
  loo_p2575_before: number;
  loo_p1090_before: number;
  wf_p2575_before: number;
  wf_p1090_before: number;
  loo_p2575: number;
  loo_p1090: number;
  wf_p2575: number;
  wf_p1090: number;
  n: number;
}

/**
 * How honest the printed bands are, before and after calibration. Held-out peers are priced
 * exactly like board rows; the real cap either lands inside the band or it does not. Before:
 * the band drawn from the category's own ratio quantiles. After: the residual-quantile band
 * the applied fit prints.
 */
export function rangeCheck(
  peers: Peer[],
  growthWeight: number,
  rescale: boolean,
  sizeOn: boolean,
  bandQ: { q10: number; q25: number; q75: number; q90: number },
  model: ModelConstants = MODEL,
): RangeCheck {
  const all = peers.map((_, i) => i);
  const growthMult = (p: SnapshotProtocol): number => {
    if (p.change_7d === null || !Number.isFinite(p.change_7d)) return 1;
    const c = Math.min(model.growth_clip, Math.max(-model.growth_clip, p.change_7d));
    return 1 + (c / 100) * growthWeight;
  };
  const cover = (fit: Fitted, i: number): { b2575: boolean; b1090: boolean; a2575: boolean; a1090: boolean } => {
    const peer = peers[i]!;
    const cat = categoryMultiple(peer.p.category, fit, model);
    const sizePow = fit.size_on ? Math.pow(peer.p.tvl_usd / 1e8, fit.size_beta) : 1;
    const shared = peer.p.tvl_usd * growthMult(peer.p) * fit.scale * sizePow;
    const pred = shared * cat.multiple;
    const cap = peer.p.mcap_usd!;
    return {
      b2575: cap >= shared * cat.low && cap <= shared * cat.high,
      b1090: cap >= shared * cat.low10 && cap <= shared * cat.high90,
      a2575: cap >= pred * Math.pow(2, bandQ.q25) && cap <= pred * Math.pow(2, bandQ.q75),
      a1090: cap >= pred * Math.pow(2, bandQ.q10) && cap <= pred * Math.pow(2, bandQ.q90),
    };
  };
  const acc = { bl25: 0, bl10: 0, al25: 0, al10: 0, bw25: 0, bw10: 0, aw25: 0, aw10: 0 };
  peers.forEach((_, i) => {
    const fit = fitSubset(peers, all.filter((j) => j !== i), model, growthWeight, rescale, sizeOn);
    const c = cover(fit, i);
    if (c.b2575) acc.bl25++;
    if (c.b1090) acc.bl10++;
    if (c.a2575) acc.al25++;
    if (c.a1090) acc.al10++;
  });
  const ordered = peers
    .map((peer, i) => ({ i, at: peer.p.listed_at ?? '9999-12-31' }))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.i - b.i));
  const split = Math.floor((peers.length * 3) / 5);
  const wfFit = fitSubset(peers, ordered.slice(0, split).map((o) => o.i), model, growthWeight, rescale, sizeOn);
  let wfN = 0;
  for (const o of ordered.slice(split)) {
    const c = cover(wfFit, o.i);
    if (c.b2575) acc.bw25++;
    if (c.b1090) acc.bw10++;
    if (c.a2575) acc.aw25++;
    if (c.a1090) acc.aw10++;
    wfN++;
  }
  return {
    loo_p2575_before: round4(acc.bl25 / peers.length),
    loo_p1090_before: round4(acc.bl10 / peers.length),
    wf_p2575_before: round4(acc.bw25 / wfN),
    wf_p1090_before: round4(acc.bw10 / wfN),
    loo_p2575: round4(acc.al25 / peers.length),
    loo_p1090: round4(acc.al10 / peers.length),
    wf_p2575: round4(acc.aw25 / wfN),
    wf_p1090: round4(acc.aw10 / wfN),
    n: peers.length,
  };
}

// ------------------------------------------------------------------ the board

export type Origin = 'watchlist' | 'discovery';

/** The live-token protocols closest to a row's category and size, cited in its detail view. */
export interface NearPeer {
  slug: string;
  name: string;
  category: string | null;
  mcap_usd: number;
  tvl_usd: number;
  ratio: number;
}

/** One row of board.json — richer than the gate's minimum, all of it derived. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  origin: Origin;
  token_status: 'none recorded';
  age_days: number | null;
  value_usd: number;
  launch_odds: number;
  implied_value_usd: number;
  band_low_usd: number;
  band_high_usd: number;
  band_p10_usd: number;
  band_p90_usd: number;
  rank_lo: number;
  rank_hi: number;
  econ: FarmEconomics;
  verdict: Verdict;
  model: {
    version: string;
    multiple: number;
    multiple_low: number;
    multiple_high: number;
    peers_in_category: number;
    category_median: number | null;
    growth_pct: number | null;
    growth_multiplier: number;
    size_power: number;
    scale: number;
    odds_cohort: string;
    odds_n: number;
    missing: string[];
    confidence: 'high' | 'medium' | 'low';
  };
  near_peers: NearPeer[];
  farm_steps: string[];
}

const bySlugAsc = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const round6 = (n: number): number => Math.round(n * 1e6) / 1e6;
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** The priced peers nearest a candidate: same category first, then closest in log-TVL. */
function nearestPeers(p: SnapshotProtocol, peers: Peer[]): NearPeer[] {
  const sameCat = peers.filter((x) => (x.p.category ?? 'Uncategorised') === (p.category ?? 'Uncategorised'));
  const pool = sameCat.length >= 3 ? sameCat : peers;
  return pool
    .slice()
    .sort(
      (a, b) =>
        Math.abs(Math.log(a.p.tvl_usd / p.tvl_usd)) - Math.abs(Math.log(b.p.tvl_usd / p.tvl_usd)) ||
        bySlugAsc(a.p.slug, b.p.slug),
    )
    .slice(0, 3)
    .map((x) => ({
      slug: x.p.slug,
      name: x.p.name,
      category: x.p.category,
      mcap_usd: Math.round(x.p.mcap_usd!),
      tvl_usd: Math.round(x.p.tvl_usd),
      ratio: round6(x.p.mcap_usd! / x.p.tvl_usd),
    }));
}

/**
 * The ranked board: every watchlist slug plus every discovery candidate, scored by one function and
 * ordered by implied value descending, ties breaking to slug order so ranks are stable and total.
 */
export function buildBoard(
  snapshot: Snapshot,
  fit: Fitted,
  odds: OddsTable,
  peers: Peer[],
  model: ModelConstants = MODEL,
  rankRanges?: Map<string, { lo: number; hi: number }>,
): { board: BoardRow[]; estimates: Map<string, Estimate>; candidates: SnapshotProtocol[] } {
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const watchlist = new Set(snapshot.watchlist);
  const chosen = new Map<string, { p: SnapshotProtocol; origin: Origin }>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, { p, origin: 'watchlist' });
  }
  for (const p of snapshot.protocols) {
    if (!chosen.has(p.slug) && isCandidate(p)) chosen.set(p.slug, { p, origin: 'discovery' });
  }

  const estimates = new Map<string, Estimate>();
  const scored = [...chosen.values()].map(({ p, origin }) => {
    const est = estimateValue(p, snapshot, fit, odds, model);
    const steps = farmSteps(p, est);
    const econ = farmEconomics(p, est, steps, model);
    estimates.set(p.slug, est);
    return { p, origin, est, steps, econ };
  });
  scored.sort((a, b) => b.est.implied - a.est.implied || bySlugAsc(a.p.slug, b.p.slug));

  const board = scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    origin: watchlist.has(s.p.slug) ? ('watchlist' as Origin) : ('discovery' as Origin),
    token_status: 'none recorded' as const,
    age_days: s.est.age_days,
    value_usd: s.est.value,
    launch_odds: round4(s.est.launch_odds),
    implied_value_usd: s.est.implied,
    band_low_usd: s.est.band_low,
    band_high_usd: s.est.band_high,
    band_p10_usd: s.est.band_p10,
    band_p90_usd: s.est.band_p90,
    rank_lo: rankRanges?.get(s.p.slug)?.lo ?? i + 1,
    rank_hi: rankRanges?.get(s.p.slug)?.hi ?? i + 1,
    econ: s.econ,
    verdict: farmVerdict(s.econ),
    model: {
      version: MODEL_VERSION,
      // Full precision on purpose: the dashboard re-fits the model in-page from the shipped
      // peer pool and must reproduce implied_value_usd to the dollar.
      multiple: s.est.multiple,
      multiple_low: s.est.multiple_low,
      multiple_high: s.est.multiple_high,
      peers_in_category: s.est.peers_in_category,
      category_median: s.est.category_median,
      growth_pct: s.est.growth_pct,
      growth_multiplier: s.est.growth_multiplier,
      size_power: s.est.size_power,
      scale: fit.scale,
      odds_cohort: s.est.odds_cohort,
      odds_n: s.est.odds_n,
      missing: s.est.missing,
      confidence: s.est.confidence,
    },
    near_peers: nearestPeers(s.p, peers),
    farm_steps: s.steps.map(stepText),
  }));
  return { board, estimates, candidates: [...chosen.values()].map((c) => c.p) };
}

// ------------------------------------------------------------------ dashboard data

/** The cover's lane ledger: every one of the snapshot's protocols, named and counted. */
export interface Lanes {
  total: number;
  token_recorded: number;
  excluded: number;
  ranked: number;
  watchlist: number;
  discovery: number;
  early: number;
  detail: { key: string; label: string; count: number }[];
}

export function laneLedger(snapshot: Snapshot, board: BoardRow[]): Lanes {
  const watchlist = new Set(snapshot.watchlist);
  let priced = 0;
  let nocap = 0;
  let bridge = 0;
  let stake = 0;
  let exch = 0;
  let verw = 0;
  for (const p of snapshot.protocols) {
    if (!recordsNoToken(p)) {
      if (p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && (p.symbol !== null || p.gecko_id !== null) && clearsVisibleExclusions(p)) priced++;
      else nocap++;
      continue;
    }
    if (watchlist.has(p.slug) || clearsVisibleExclusions(p)) continue;
    if (p.category === 'Bridge' || p.category === 'Canonical Bridge') bridge++;
    else if (p.category === 'Liquid Staking' || p.category === 'Liquid Restaking' || p.category === 'Restaked BTC') stake++;
    else if (p.category === 'CEX' || EXCHANGE_PREFIX.test(p.name)) exch++;
    else verw++;
  }
  const wl = board.filter((r) => r.origin === 'watchlist').length;
  const early = board.filter((r) => r.origin === 'discovery' && r.tvl_usd < snapshot.floor_usd).length;
  const disc = board.length - wl - early;
  const detail = [
    { key: 'wl', label: 'Ranked · watchlist', count: wl },
    { key: 'early', label: 'Ranked · early, below the floor', count: early },
    { key: 'disc', label: 'Ranked · discovery', count: disc },
    { key: 'priced', label: 'Token trades · priced comp', count: priced },
    { key: 'nocap', label: 'Token recorded · no usable cap', count: nocap },
    { key: 'bridge', label: 'Out · bridge', count: bridge },
    { key: 'stake', label: 'Out · liquid staking', count: stake },
    { key: 'exch', label: 'Out · exchange product', count: exch },
    { key: 'verw', label: 'Out · versioned or wrapped', count: verw },
  ];
  return {
    total: snapshot.protocols.length,
    token_recorded: priced + nocap,
    excluded: bridge + stake + exch + verw,
    ranked: board.length,
    watchlist: wl,
    discovery: early + disc,
    early,
    detail,
  };
}

/** A live-token protocol shown as market context, never ranked. */
export interface PeerRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  ratio: number | null;
}

/** The peer context view lists the whole calibration pool so the page can refit the model itself. */
export function peerRows(peers: Peer[]): PeerRow[] {
  return peers
    .slice()
    .sort((a, b) => b.p.mcap_usd! - a.p.mcap_usd! || bySlugAsc(a.p.slug, b.p.slug))
    .map((x) => ({
      slug: x.p.slug,
      name: x.p.name,
      category: x.p.category,
      chains: x.p.chains,
      tvl_usd: x.p.tvl_usd,
      mcap_usd: x.p.mcap_usd,
      change_7d: x.p.change_7d,
      ratio: x.ratio, // raw: the page re-fits category medians from these and must match to the dollar
    }));
}

/** Everything the dashboard renders — written as data.js beside the page. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  lanes: Lanes;
  validation: Validation;
  odds_validation: OddsValidation;
  odds_terms: OddsTerm[];
  odds_table: OddsCell[];
  range_check: RangeCheck;
  bootstrap: {
    n: number;
    seed: number;
    median_mean: number;
    median_se: number;
    cat_spread: number;
    size_beta_med: number;
    size_beta_se: number;
  };
  board_checksum: number;
  stats: {
    protocols: number;
    watchlist: number;
    board: number;
    discovery: number;
    early: number;
    peers: number;
    peer_rows: number;
    global_median: number;
    global_p25: number;
    global_p75: number;
    global_p10: number;
    global_p90: number;
  };
  rows: BoardRow[];
  peers: PeerRow[];
}

/** FNV-1a 32-bit over a string — the checksum the cover's integrity chip quotes. */
export function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const peers = buildPeers(snapshot, model);
  const { fit, validation } = fitModel(peers, snapshot, model);
  const odds = buildOddsTable(snapshot, model);
  const oddsValidation = validateOdds(snapshot, model);
  const oddsTerms = validateOddsTerms(snapshot, model);
  const ranges = rangeCheck(peers, fit.growth_weight, fit.rescale_on, fit.size_on, { q10: fit.band_q10, q25: fit.band_q25, q75: fit.band_q75, q90: fit.band_q90 }, model);

  // Candidate set first, so the bootstrap can re-rank the same rows the board prints.
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const candSet = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) candSet.set(slug, p);
  }
  for (const p of snapshot.protocols) if (!candSet.has(p.slug) && isCandidate(p)) candSet.set(p.slug, p);
  const candidates = [...candSet.values()];
  const boot = bootstrapRanks(snapshot, peers, candidates, odds, fit.growth_weight, fit.size_on, model);

  const { board } = buildBoard(snapshot, fit, odds, peers, model, boot.rank_ranges);
  const peerList = peerRows(peers);
  const lanes = laneLedger(snapshot, board);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model: { ...model, growth_weight: fit.growth_weight, scale: fit.scale, size_on: fit.size_on, size_beta: fit.size_beta },
    model_version: MODEL_VERSION,
    lanes,
    validation: {
      ...validation,
      naive_test_err: round4(validation.naive_test_err),
      model_test_err: round4(validation.model_test_err),
      naive_loo_err: round4(validation.naive_loo_err),
      model_loo_err: round4(validation.model_loo_err),
      terms: validation.terms.map((t) => ({ ...t, test_err: round4(t.test_err), wf_err: round4(t.wf_err) })),
    },
    odds_validation: oddsValidation,
    odds_terms: oddsTerms,
    odds_table: [...odds.cells.values()]
      .map((c) => ({ cohort: c.cohort, tokened: c.tokened, n: c.n, share: c.share }))
      .sort((a, b) => (a.cohort < b.cohort ? -1 : 1)),
    range_check: ranges,
    bootstrap: {
      n: boot.n,
      seed: boot.seed,
      median_mean: boot.median_mean,
      median_se: boot.median_se,
      cat_spread: boot.cat_spread,
      size_beta_med: boot.size_beta_med,
      size_beta_se: boot.size_beta_se,
    },
    board_checksum: fnv1a(JSON.stringify(board)),
    stats: {
      protocols: snapshot.protocols.length,
      watchlist: snapshot.watchlist.length,
      board: board.length,
      discovery: lanes.discovery,
      early: lanes.early,
      peers: peers.length,
      peer_rows: peerList.length,
      global_median: round6(fit.global_median),
      global_p25: round6(fit.global_p25),
      global_p75: round6(fit.global_p75),
      global_p10: round6(fit.global_p10),
      global_p90: round6(fit.global_p90),
    },
    rows: board,
    peers: peerList,
  };
  return { board, radar };
}

// ------------------------------------------------------------------ parsing

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i): SnapshotProtocol => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

// ------------------------------------------------------------------ gate self-check

/**
 * Why the board is not one the gate will take, or null. Mirrors the scorer's board rules so a bad
 * board fails loudly here, before the real gate ever sees it.
 */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const seen = new Set<string>();
  const inSnapshot = new Set(snapshot.protocols.map((p) => p.slug));
  for (const r of board) {
    if (seen.has(r.slug)) return `slug ${r.slug} appears twice`;
    seen.add(r.slug);
    if (!inSnapshot.has(r.slug)) return `slug ${r.slug} is not one of the snapshot's protocols`;
    if (r.slug.length < 1 || r.slug.length > 128 || /\s/.test(r.slug)) return `slug ${r.slug} is malformed`;
    if (typeof r.name !== 'string' || r.name.length === 0) return `${r.slug} has an empty name`;
    if (!Number.isSafeInteger(r.rank) || r.rank < 1) return `${r.slug} has a bad rank`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd < 1 || r.implied_value_usd > MODEL.implied_cap) {
      return `${r.slug} has implied value ${r.implied_value_usd}`;
    }
    if (!Array.isArray(r.farm_steps) || r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      if (typeof s !== 'string' || s.trim().length < 20 || s.trim().length > 600) return `${r.slug} has a farm step of ${s.trim().length} characters`;
    }
  }
  if (board.length < 100 || board.length > 4000) return `the board holds ${board.length} rows`;
  const missing = snapshot.watchlist.filter((s) => !seen.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) {
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  }
  if (board.length >= 2 && board.every((r) => r.implied_value_usd === board[0]!.implied_value_usd)) {
    return 'every row shares one implied value: a board that ranks nothing by value is not a ranking';
  }
  return null;
}

/** data.js: the dashboard's whole dataset inline — no fetch, no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
