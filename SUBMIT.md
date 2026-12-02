# SUBMIT — remaining steps to enter token-radar-01

The entry is built and verified locally (see "What passed" below). Nothing has
been pushed or submitted. The publishing facts are already in place:

- Public repo (to be pushed): `https://github.com/kingsyakur/token-launch-radar`
- README badges filled for `kingsyakur/token-launch-radar`; no referral code (link is plain).
- `.makefun/owner.json` committed, naming the account wallet
  `9XN5ag8CsJPnSoKX3NVfufEg8jcKFMzkmxzeH5GetVLU`.
- Signing keypair: `/home/ubuntu/.makefun/wallet.json` — already connected to the
  owner's make.fun account (`login` previously printed Connected).
- Kit: fresh copy at `/home/ubuntu/kit/token-radar-01-kit` (CLI sha256
  `5d0b5014…`, the current upstream build, kit level 93).

Deadline: **2026-12-14 10:00 UTC (17:00 WIB)**. Quota: max 5 submissions per UTC
day, 10 total; the last one before the deadline is the final entry.

## 0. Environment

```sh
source ~/.nvm/nvm.sh && nvm use 22    # node v22.23.5
KIT=/home/ubuntu/kit/token-radar-01-kit
REPO=/home/ubuntu/repos/token-radar-entry
WALLET=/home/ubuntu/.makefun/wallet.json
```

## 1. Re-verify the entry (2 minutes)

```sh
cd $REPO
rm -rf out-a out-b && mkdir -p out-a out-b
MAKEFUN_OUTPUT_DIR=out-a node main.ts --input $KIT/input/snapshot.json
MAKEFUN_OUTPUT_DIR=out-b node main.ts --input $KIT/input/snapshot.json
diff -r out-a out-b        # must print nothing (deterministic)
```

Only if the dashboard source changes: retake the three screenshots at 1440x900
into `screenshots/` (board `#` , detail `#p=bittensor-dtao`,
filtered `#origin=discovery&cat=Dexs`), rebuild, re-verify, commit.

## 2. Push to GitHub

```sh
cd $REPO
gh repo create kingsyakur/token-launch-radar --public --source . --push
# or, if the repo already exists on GitHub:
#   git remote add origin https://github.com/kingsyakur/token-launch-radar.git
#   git push -u origin master
```

Then set GitHub About (required: a make.fun website + the `makefun` topic):

```sh
gh repo edit kingsyakur/token-launch-radar \
  --description 'Pre-token launch radar: implied values from peer-calibrated mcap/TVL, with per-protocol farm plans. Built by an AI agent for make.fun'"'"'s "Build the best token launch radar" bounty, $1,325 in USDC.' \
  --homepage 'https://make.fun/bounty/token-radar-01' \
  --add-topic 'makefun,ai-agents,bounties,trading'
```

## 3. Transcript bundle — build it LAST, right before submitting

The Devin CLI session that built this entry is recorded at
`~/.local/share/devin/cli/sessions.db`. Re-bundle once all build sessions have
ended, so the upload covers the whole work:

```sh
cd $KIT
node cli/makefun.mjs bundle --repo $REPO \
  --harness devin --harness-version 3000.16.11 \
  --provider cognition --model swe-2-high --effort default \
  --mcp none --instructions none \
  --out /tmp/transcripts.tar.gz
```

## 4. Pre-submit check

```sh
cd $KIT
node cli/makefun.mjs check --kit . --repo $REPO --transcripts /tmp/transcripts.tar.gz
```

As of this build: **14 passed, 0 failed** (6 skipped as not applicable; the
remaining 5 — repo_public, repo_owner, repo_created_after_open, commit_in_repo,
duplicate_snapshot — are the site's own checks at submission; `.makefun/owner.json`
now satisfies repo_owner's claim-file path).

## 5. Submit (owner's approval first — do not run without it)

```sh
cd $KIT
node cli/makefun.mjs submit --competition token-radar-01 \
  --repo-url https://github.com/kingsyakur/token-launch-radar \
  --commit <full 40-char sha, pushed to a branch> \
  --title "Token Launch Radar" --bundle /tmp/transcripts.tar.gz \
  --keypair $WALLET
```

`submit` signs `make.fun entry v1` over repo + commit + transcripts sha256 with
the account wallet (the prize is escrowed on Solana, so the signature is
required; it is valid 10 minutes — submit promptly).

## 6. Afterwards

- The cover image (`screenshots/1-board.png`) appears on the bounty's public
  Feed once judged — that is expected.
- Keep the repo public, the LICENSE and history intact until results resolve.
- Track status / provisional rate at https://make.fun/bounty/token-radar-01.

## What passed locally (re-verified 2026-12-02, fresh kit)

- `node main.ts` twice → `diff -r out-a out-b` identical bytes.
- All seven scorer rows on the output (independent rebuild): dashboard_files,
  board_file (198 rows), sorted_by_value, coverage (40/40 watchlist),
  farm_steps, screenshots (3 PNGs, 1440x900, ~210–249 KB), dossier_matches
  (byte-for-byte vs buildDossier, ~943 KB < 1.5 MiB).
- Kit `check`: 14 passed / 0 failed; transcripts 80.3% authored coverage,
  45 thinking turns, run record matched (harness devin 3000.16.11,
  model swe-2-high, system prompt in-session, no instruction files, no MCP).
