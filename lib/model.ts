// Token Launch Radar — the valuation model.
//
// One sealed DefiLlama snapshot in, one ranked board out. The board covers every slug on the
// snapshot's watchlist (the floor, never the ceiling) and every other protocol whose record shows
// no token once the same visible exclusions are applied: bridges, wrapped or staked products,
// versioned pools and exchange-issued products. Protocols whose record already carries a token are
// never ranked; they calibrate the model and sit in a separate peer view.
//
// Implied value answers one question: "if this protocol launched a token with its record unchanged,
// what circulating market cap would comparable protocols trade at?" It is a market-cap analogue
// conditional on launch — not an FDV, a price target, a launch probability, or an airdrop promise.
//
//   multiple   = category peer median of clamp(mcap_usd / tvl_usd, 0.05, 8),
//                shrunk toward the global peer median with weight peers / (peers + 8)
//   growth     = 1 + clip(change_7d, -40, +40) / 100 * 0.5      (missing change -> 1, flagged)
//   maturity   = 0.85 + 0.30 * age_days / (age_days + 365)      (missing age    -> 1, flagged)
//   implied    = clamp(round(tvl_usd * multiple * growth * maturity), 1, 1e14)
//
// A low/high band reuses the same shrinkage on the peers' 25th/75th percentile ratios, holding
// every other input fixed. It is a sensitivity band, not a confidence interval. No protocol name
// appears anywhere in this file: the same function scores every row, and that is what keeps the
// radar honest — it finds pre-token protocols a hand-picked list would miss.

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
  maturity_base: number;
  maturity_gain: number;
  maturity_horizon: number;
  implied_cap: number;
}

export const MODEL: ModelConstants = {
  ratio_floor: 0.05,
  ratio_cap: 8,
  shrink_prior: 8,
  growth_clip: 40,
  growth_weight: 0.5,
  maturity_base: 0.85,
  maturity_gain: 0.3,
  maturity_horizon: 365,
  implied_cap: 100_000_000_000_000,
};

export const MODEL_VERSION = 'peer-ratio-1';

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

/** The model's calibration set: protocols whose token already trades. */
export interface PeerPool {
  size: number;
  global_p25: number;
  global_median: number;
  global_p75: number;
  by_category: Map<string, number[]>;
}

/**
 * Peers are snapshot rows with a positive market cap, positive TVL and a token marker, minus the
 * same visible exclusions candidates face. Their mcap/TVL ratios, clamped to [ratio_floor,
 * ratio_cap], are the evidence every implied value leans on.
 */
export function buildPeerPool(snapshot: Snapshot, model: ModelConstants = MODEL): PeerPool {
  const ratios: number[] = [];
  const byCategory = new Map<string, number[]>();
  for (const p of snapshot.protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    if (p.symbol === null && p.gecko_id === null) continue;
    if (!clearsVisibleExclusions(p)) continue;
    const ratio = Math.min(model.ratio_cap, Math.max(model.ratio_floor, p.mcap_usd / p.tvl_usd));
    ratios.push(ratio);
    const key = p.category ?? 'Uncategorised';
    const list = byCategory.get(key);
    if (list === undefined) byCategory.set(key, [ratio]);
    else list.push(ratio);
  }
  const sortedAll = asc(ratios);
  const sortedCats = new Map<string, number[]>();
  for (const [key, list] of byCategory) sortedCats.set(key, asc(list));
  return {
    size: ratios.length,
    global_p25: percentile(sortedAll, 0.25),
    global_median: percentile(sortedAll, 0.5),
    global_p75: percentile(sortedAll, 0.75),
    by_category: sortedCats,
  };
}

/** The shrunk multiple for one category, plus the evidence behind it. */
export function categoryMultiple(
  category: string | null,
  pool: PeerPool,
  model: ModelConstants = MODEL,
): { multiple: number; low: number; high: number; peers: number; category_median: number | null } {
  const key = category ?? 'Uncategorised';
  const list = pool.by_category.get(key) ?? [];
  const n = list.length;
  const categoryMedian = n === 0 ? null : percentile(list, 0.5);
  const multiple = shrink(categoryMedian ?? NaN, pool.global_median, n, model.shrink_prior);
  const low = shrink(n === 0 ? NaN : percentile(list, 0.25), pool.global_p25, n, model.shrink_prior);
  const high = shrink(n === 0 ? NaN : percentile(list, 0.75), pool.global_p75, n, model.shrink_prior);
  return {
    multiple: Math.min(model.ratio_cap, Math.max(model.ratio_floor, multiple)),
    low: Math.min(model.ratio_cap, Math.max(model.ratio_floor, low)),
    high: Math.min(model.ratio_cap, Math.max(model.ratio_floor, high)),
    peers: n,
    category_median: categoryMedian,
  };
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

export interface Estimate {
  implied: number;
  band_low: number;
  band_high: number;
  multiple: number;
  multiple_low: number;
  multiple_high: number;
  peers_in_category: number;
  category_median: number | null;
  growth_pct: number | null;
  growth_multiplier: number;
  age_days: number | null;
  maturity_multiplier: number;
  missing: string[];
  confidence: 'high' | 'medium' | 'low';
}

/** The implied value of one candidate, every input from the snapshot, every adjustment explainable. */
export function estimateValue(
  p: SnapshotProtocol,
  snapshot: Snapshot,
  pool: PeerPool,
  model: ModelConstants = MODEL,
): Estimate {
  const cat = categoryMultiple(p.category, pool, model);
  const missing: string[] = [];

  let growthPct: number | null = null;
  let growthMult = 1;
  if (p.change_7d !== null && Number.isFinite(p.change_7d)) {
    growthPct = Math.min(model.growth_clip, Math.max(-model.growth_clip, p.change_7d));
    growthMult = 1 + (growthPct / 100) * model.growth_weight;
  } else {
    missing.push('change_7d');
  }

  const age = daysTracked(snapshot.as_of, p.listed_at);
  let maturityMult = 1;
  if (age !== null) {
    maturityMult = model.maturity_base + (model.maturity_gain * age) / (age + model.maturity_horizon);
  } else {
    missing.push('listed_at');
  }

  const shared = p.tvl_usd * growthMult * maturityMult;
  const implied = Math.min(model.implied_cap, Math.max(1, Math.round(shared * cat.multiple)));
  const bandLow = Math.min(model.implied_cap, Math.max(1, Math.round(shared * cat.low)));
  const bandHigh = Math.min(model.implied_cap, Math.max(1, Math.round(shared * cat.high)));
  // How much the estimate leans on evidence: deep peer samples with full inputs read high, thin
  // categories or missing figures read low. It grades the data behind the number, never the number.
  const confidence: Estimate['confidence'] =
    cat.peers >= 8 && missing.length === 0 ? 'high' : cat.peers <= 2 || missing.length >= 2 ? 'low' : 'medium';
  return {
    implied,
    band_low: Math.min(bandLow, implied),
    band_high: Math.max(bandHigh, implied),
    multiple: cat.multiple,
    multiple_low: cat.low,
    multiple_high: cat.high,
    peers_in_category: cat.peers,
    category_median: cat.category_median,
    growth_pct: growthPct,
    growth_multiplier: growthMult,
    age_days: age,
    maturity_multiplier: maturityMult,
    missing,
    confidence,
  };
}

// ------------------------------------------------------------------ farm plans

/** The chain a plan names first, or a neutral phrase when the record lists none. */
function primaryChain(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'the chain its app deploys to';
}

/**
 * A working size for the position, scaled to the protocol's TVL so the hint tracks the record
 * rather than a fixed number. Deliberately modest: it is a suggested qualifying size, and the plan
 * says to scale it to the reader's own risk.
 */
export function suggestedCapital(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 500;
  if (p.tvl_usd >= 1_000_000_000) return 300;
  if (p.tvl_usd >= 250_000_000) return 200;
  if (p.tvl_usd >= 50_000_000) return 100;
  return 50;
}

/** A TVL figure as compact words for plan text: $2.8B, $310M, $18M. */
function tvlShort(tvl: number): string {
  if (tvl >= 1e9) return `${(tvl / 1e9).toFixed(1)}B`;
  if (tvl >= 1e6) return `${Math.round(tvl / 1e6)}M`;
  return `${Math.round(tvl / 1e3)}K`;
}

/** Weeks of regular activity to aim for: newer records get a longer qualifying habit. */
function activityWeeks(age: number | null): number {
  if (age === null) return 6;
  if (age < 180) return 8;
  if (age < 365) return 6;
  return 4;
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

/** One farm step: the action, an estimated cost, and an estimated time. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** The gate's shape for one step: a trimmed string of 20 to 600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 597)}...`;
  if (s.trim().length < 20) s = `${s} Record it in your farm log.`;
  return s;
}

/**
 * A protocol's farm plan: research first (free), then the category's economic action, upkeep,
 * verification with an explicit stop condition, and an exit. Every step is derived from the
 * record — category, chains, TVL, days tracked — and nothing asserts a reward exists.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = primaryChain(p);
  const capital = suggestedCapital(p);
  const weeks = activityWeeks(age);
  const acts = categoryActions(p, capital, chain);
  const catName = p.category ?? 'Uncategorised';
  return [
    {
      text: `Research only, no spend: open ${p.name}'s official site and docs from its DefiLlama listing (the snapshot's source), confirm the app domain and any published contract addresses yourself, and read its token or points announcements if any exist.`,
      cost: '$0',
      time: '20-30 minutes',
    },
    {
      text: `Set up a dedicated wallet for this farm on ${chain}, fund it with that chain's gas token plus about $${capital} of working capital, and keep the seed phrase offline. A position of this size is a small fraction of the protocol's $${tvlShort(p.tvl_usd)} TVL, so it should not move its markets.`,
      cost: `about $${capital} capital plus roughly $3-10 of gas`,
      time: '15 minutes',
    },
    {
      text: acts.primary,
      cost: `about $${capital} of capital at risk, plus gas`,
      time: '20-30 minutes including confirmations',
    },
    {
      text: acts.followup,
      cost: 'gas only, under $5 in most conditions',
      time: '10 minutes',
    },
    {
      text: `Keep the position active for about ${weeks} weeks: one genuine interaction a week (deposit, swap, repay, claim of accrued yield). This cadence is a heuristic for looking organic, not a promised qualifying rule.`,
      cost: `the $${capital} stays committed; roughly $2-5 gas a week`,
      time: `${weeks} weeks, about 10 minutes a week`,
    },
    {
      text: `Verify before trusting: ${p.name} records no token in the snapshot, so treat every airdrop or points claim as unconfirmed until ${p.name}'s own channels say it. Stop condition: if the domain, contracts or team cannot be verified, or promised rewards exist only in third-party posts, withdraw and walk away.`,
      cost: '$0 to check; never pay to "unlock" a claim',
      time: '10 minutes a week',
    },
    {
      text: `Exit cleanly when you stop: unwind the position, bridge back if needed, revoke token approvals, and move funds to your main wallet. Log the wallet, dates and transactions so the position is auditable.`,
      cost: 'exit gas only',
      time: '20-30 minutes',
    },
  ];
}

// ------------------------------------------------------------------ the board

export type Origin = 'watchlist' | 'discovery';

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
  implied_value_usd: number;
  band_low_usd: number;
  band_high_usd: number;
  model: {
    version: string;
    multiple: number;
    multiple_low: number;
    multiple_high: number;
    peers_in_category: number;
    category_median: number | null;
    growth_pct: number | null;
    growth_multiplier: number;
    maturity_multiplier: number;
    missing: string[];
    confidence: 'high' | 'medium' | 'low';
  };
  farm_steps: string[];
}

const bySlugAsc = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const round6 = (n: number): number => Math.round(n * 1e6) / 1e6;
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/**
 * The ranked board: every watchlist slug plus every discovery candidate, scored by one function and
 * ordered by implied value descending, ties breaking to slug order so ranks are stable and total.
 */
export function buildBoard(
  snapshot: Snapshot,
  pool: PeerPool,
  model: ModelConstants = MODEL,
): { board: BoardRow[]; estimates: Map<string, Estimate> } {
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
    const est = estimateValue(p, snapshot, pool, model);
    estimates.set(p.slug, est);
    return { p, origin, est };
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
    implied_value_usd: s.est.implied,
    band_low_usd: s.est.band_low,
    band_high_usd: s.est.band_high,
    model: {
      version: MODEL_VERSION,
      multiple: round6(s.est.multiple),
      multiple_low: round6(s.est.multiple_low),
      multiple_high: round6(s.est.multiple_high),
      peers_in_category: s.est.peers_in_category,
      category_median: s.est.category_median === null ? null : round6(s.est.category_median),
      growth_pct: s.est.growth_pct === null ? null : round4(s.est.growth_pct),
      growth_multiplier: round6(s.est.growth_multiplier),
      maturity_multiplier: round6(s.est.maturity_multiplier),
      missing: s.est.missing,
      confidence: s.est.confidence,
    },
    farm_steps: farmSteps(s.p, s.est.age_days).map(stepText),
  }));
  return { board, estimates };
}

// ------------------------------------------------------------------ dashboard data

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

/** How many live-token protocols the peer context view lists, by market cap. */
export const PEER_ROWS = 48;

export function peerRows(snapshot: Snapshot): PeerRow[] {
  return snapshot.protocols
    .filter((p) => !recordsNoToken(p))
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || bySlugAsc(a.slug, b.slug))
    .slice(0, PEER_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
      ratio: p.mcap_usd !== null && p.tvl_usd > 0 ? round6(p.mcap_usd / p.tvl_usd) : null,
    }));
}

/** Everything the dashboard renders — written as data.js beside the page. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  stats: {
    protocols: number;
    watchlist: number;
    board: number;
    discovery: number;
    peers: number;
    peer_rows: number;
    global_median: number;
    global_p25: number;
    global_p75: number;
  };
  rows: BoardRow[];
  peers: PeerRow[];
}

export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const pool = buildPeerPool(snapshot, model);
  const { board } = buildBoard(snapshot, pool, model);
  const peers = peerRows(snapshot);
  const discovery = board.filter((r) => r.origin === 'discovery').length;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    stats: {
      protocols: snapshot.protocols.length,
      watchlist: snapshot.watchlist.length,
      board: board.length,
      discovery,
      peers: pool.size,
      peer_rows: peers.length,
      global_median: round6(pool.global_median),
      global_p25: round6(pool.global_p25),
      global_p75: round6(pool.global_p75),
    },
    rows: board,
    peers,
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
