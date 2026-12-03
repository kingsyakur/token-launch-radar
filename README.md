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
The emitted dashboard shows the ranked board sortable by net $/hour, a
per-protocol breakdown with cost waterfall and sensitivity band, a nine-step
costed farm plan with a farm/thin/skip verdict per row, and a live-token peer
context view — all offline, no framework, no network.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json
# then open out/dashboard/index.html in a browser
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
