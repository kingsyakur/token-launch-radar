# token-radar-entry

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/kingsyakur/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/kingsyakur/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar for make.fun's "Build the best token launch radar" bounty.
`main.ts` (Node 22, standard library only) reads a sealed DefiLlama snapshot of
758 protocols and ranks every protocol that records no token by implied expected
value: a circulating market-cap analogue calibrated on the snapshot's own
live-token peers, times the launch odds the peers' record gives a protocol of
that age and size. Every model term is kept only if it beats a leave-one-out /
walk-forward test on data the fit never saw, and the odds model itself is
validated the same way (held-out Brier vs base rate, AUC, reliability buckets).
Two hundred seeded bootstrap refits give every row a rank range and the fitted
multiple a standard error; a range-calibration check reports how often held-out
peer caps actually land inside the printed P25–P75 and P10–P90 bands; and the
page re-fits the whole model in-browser from the shipped peer pool and prints
the match against board.json. The dashboard shows a KPI strip of out-of-sample
answers, a 758-protocol accounting ledger, an evidence panel with the
term-by-term held-out tables (value and odds, with noise controls that must
fail), the ranked board sortable by net $/hour with verdict filter tabs, a
deposit selector, a drop-share slider and CSV/JSON export, and a full-page
per-protocol view: the figure chain with each term's held-out miss, a drop-share
× deposit net grid against T-bill benchmarks, nearest priced peers, and a
nine-step costed farm plan — all offline, no framework, no network.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json
# then open out/dashboard/index.html in a browser
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
