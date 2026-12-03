# token-radar-entry

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/kingsyakur/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/kingsyakur/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar for make.fun's "Build the best token launch radar" bounty.
`main.ts` (Node 22, standard library only) reads a sealed DefiLlama snapshot of
758 protocols and ranks every protocol that records no token by implied expected
value: a circulating market-cap analogue calibrated on the snapshot's own
live-token peers — a shrunk category median times a fitted size curve
(cap ∝ TVL^β, Theil–Sen log-log, β ≈ −0.38, kept because it beat the flat
multiple on both held-out tests) — times the launch odds the peers' record
gives a protocol of that age and size. Every model term is kept only if it
beats a leave-one-out / walk-forward test on data the fit never saw, and the
odds model itself is validated the same way (held-out Brier vs base rate, AUC,
reliability buckets). Two hundred seeded bootstrap refits give every row a
rank range and the fitted coefficients (multiple, slope) standard errors; the
P25–P75 and P10–P90 bands are calibrated to held-out residual quantiles, with
before/after coverage printed; and the page re-fits the whole model in-browser
from the shipped peer pool and prints the match against board.json. The
dashboard shows a KPI strip of out-of-sample answers, a 758-protocol
accounting ledger, an evidence panel with the term-by-term held-out tables
(value and odds, with noise controls that must fail), the ranked board
sortable by net $/hour with verdict filter tabs, a deposit selector, a
drop-share slider and CSV/JSON export, and a full-page per-protocol view: the
figure chain with each term's held-out miss, a drop-share × deposit net grid
against T-bill benchmarks — every cell priced by the same function as the
verdict, on the shared $10,000 × 12-week ticket, with the row's own scenario
outlined — nearest priced peers, and a nine-step costed farm plan — all
offline, no framework, no network.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json
# then open out/dashboard/index.html in a browser
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
