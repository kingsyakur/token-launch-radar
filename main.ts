// Token Launch Radar — the program the grader runs.
//
// Reads the sealed snapshot at /input/snapshot.json (or --input <file|dir>), ranks every pre-token
// candidate by an implied value: a peer-calibrated market-cap estimate (terms kept only if they
// beat a leave-one-out test on the snapshot's own live-token peers) times empirical launch odds
// for its age × size cohort — and writes to /output:
//   board.json      the ranked board (watchlist covered, discoveries below the floor included)
//   data.js         the dashboard's dataset, generated from the same board
//   dashboard/      this repository's static page, copied verbatim (renders with no network)
//   screenshots/    this repository's three captured views, copied verbatim
//   dossier.json    buildDossier from vendor/makefun-board.ts, byte for byte what the scorer checks
//
// Node 22, standard library only, no network, deterministic: two runs write identical bytes.
// Locally:  mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../kit/input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const TEXT_MAX_BYTES = 65_536;
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq === undefined ? fallback : eq.slice(name.length + 3);
}

function fail(message: string): never {
  process.stderr.write(`token-radar: ${message}\n`);
  process.exit(1);
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  fail(`no snapshot at ${inputFile}: pass --input <snapshot.json|dir> or mount the sealed /input`);
}
const outDir = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) fail(`the model wrote a board the gate refuses: ${issue}`);

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(outDir, 'data.js'), dataScript(radar));

function copyTree(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from).sort()) {
    if (name.startsWith('.')) continue;
    const src = join(from, name);
    if (!statSync(src).isFile()) continue;
    copyFileSync(src, join(to, name));
    copied.push(name);
  }
  return copied;
}

const page = copyTree(join(HERE, 'dashboard'), join(outDir, 'dashboard'));

// The gate's dashboard_files row, checked here so a broken page fails before the scorer sees it:
// index.html plus at least one .css and one .js, and no http(s) address in an HTML attribute value,
// an inline <style> body, a CSS file, or a JavaScript import/require/dynamic-import specifier.
function dashboardIssue(dir: string, files: string[]): string | null {
  const lower = files.map((f) => f.toLowerCase());
  if (!lower.includes('index.html')) return 'dashboard/ has no index.html';
  if (!lower.some((f) => f.endsWith('.css'))) return 'dashboard/ has no .css file';
  if (!lower.some((f) => f.endsWith('.js'))) return 'dashboard/ has no .js file';
  const attr = /(?:src|href|xlink:href|action|formaction|poster|data|srcset)\s*=\s*["']?https?:\/\//i;
  const styleBody = /<style[^>]*>[\s\S]*?https?:\/\//i;
  const jsSpecifier = /(?:import\s+(?:[^'"]*\sfrom\s*)?|export\s+[^'"]*\sfrom\s+|require\s*\(|import\s*\()\s*['"]https?:\/\//;
  for (const name of files) {
    const text = readFileSync(join(dir, name), 'utf8');
    if (name.endsWith('.html') && (attr.test(text) || styleBody.test(text))) return `${name} names a network address`;
    if (name.endsWith('.css') && /https?:\/\//.test(text)) return `${name} names a network address`;
    if (name.endsWith('.js') && jsSpecifier.test(text)) return `${name} imports a network address`;
  }
  return null;
}
const pageIssue = dashboardIssue(join(outDir, 'dashboard'), page);
if (pageIssue !== null) fail(`dashboard: ${pageIssue}`);

const shots = copyTree(join(HERE, 'screenshots'), join(outDir, 'screenshots'));
if (shots.length < 3) fail(`screenshots/ holds ${shots.length} images: hand in 3 — board, detail, filtered`);
if (shots.length > 4) fail(`screenshots/ holds ${shots.length} images: the gate takes at most 4`);
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) fail(`screenshots/${name}: names are letters, digits and . _ -`);
}

writeFileSync(
  join(outDir, 'dossier.json'),
  buildDossier(outDir, {
    text_max_bytes: TEXT_MAX_BYTES,
    screenshots: { max: 4, max_bytes: 524_288 },
    dashboard: { max_files: 400, max_bytes: 4_194_304 },
  }),
);

const discovery = board.filter((r) => r.origin === 'discovery').length;
const top = board.slice(0, 3).map((r) => `${r.rank}. ${r.slug} $${Math.round(r.implied_value_usd / 1e6)}M`).join('  ');
const v = radar.validation;
const kept = v.terms.filter((t) => t.verdict === 'kept').map((t) => t.term.trim());
const dropped = v.terms.filter((t) => t.verdict === 'rejected').map((t) => t.term.trim());
process.stdout.write(
  `token-radar: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} watchlist, ` +
    `${board.length} board rows (${discovery} discoveries, ${radar.stats.peers} calibration peers)\n` +
    `token-radar: ${v.protocol}\n` +
    `token-radar: held-out LOO ${v.naive_loo_err} naive → ${v.model_loo_err} model; walk-forward ${v.naive_test_err} → ${v.model_test_err}; ` +
    `kept [${kept.join(', ')}], rejected [${dropped.join(', ')}]\n` +
    `token-radar: odds LOO Brier ${radar.odds_validation.loo_brier} vs ${radar.odds_validation.loo_brier_base} base (AUC ${radar.odds_validation.loo_auc}); ` +
    `WF Brier ${radar.odds_validation.wf_brier} vs ${radar.odds_validation.wf_brier_base} (AUC ${radar.odds_validation.wf_auc}) — odds term ${radar.odds_validation.kept ? 'kept' : 'rejected'}\n` +
    `token-radar: range honesty calibrated — inside P25-P75 ${Math.round(radar.range_check.loo_p2575_before * 100)}%→${Math.round(radar.range_check.loo_p2575 * 100)}% LOO / ` +
    `${Math.round(radar.range_check.wf_p2575_before * 100)}%→${Math.round(radar.range_check.wf_p2575 * 100)}% WF, inside P10-P90 ` +
    `${Math.round(radar.range_check.loo_p1090_before * 100)}%→${Math.round(radar.range_check.loo_p1090 * 100)}% / ` +
    `${Math.round(radar.range_check.wf_p1090_before * 100)}%→${Math.round(radar.range_check.wf_p1090 * 100)}%; ` +
    `bootstrap ${radar.bootstrap.n} refits: multiple ${radar.bootstrap.median_mean}±${radar.bootstrap.median_se}, slope ${radar.bootstrap.size_beta_med}±${radar.bootstrap.size_beta_se}, checksum ${radar.board_checksum.toString(16)}\n` +
    `token-radar: top of board — ${top}\n` +
    `token-radar: wrote board.json, data.js, dashboard/ (${page.length} files), screenshots/ (${shots.length}) and dossier.json under ${outDir}\n`,
);
