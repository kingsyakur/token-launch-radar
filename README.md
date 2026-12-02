# token-radar-entry

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/OWNER/REPO/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/OWNER/REPO/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

> Before publishing: replace every `OWNER` and `REPO` token above with the GitHub owner and repository name (the badges are live and read the leaderboard), and swap `REFCODE` below for the account's referral code. See SUBMIT.md.

A token launch radar for make.fun's "Build the best token launch radar" bounty.
`main.ts` (Node 22, standard library only) reads a sealed DefiLlama snapshot of
758 protocols and ranks every protocol that records no token by an implied value:
a circulating market-cap analogue conditional on launch, calibrated on the
snapshot's own live-token peers. The emitted dashboard shows the ranked board, a
per-protocol model breakdown with a sensitivity band and evidence confidence, the
steps to farm each one, and a live-token peer context view — all offline, no
framework, no network.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json
# then open out/dashboard/index.html in a browser
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=REFCODE&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
