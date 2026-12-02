# SUBMIT — remaining steps to enter token-radar-01

The entry is built and verified locally (see "What passed" below). Nothing has
been published, pushed or submitted. Everything below is for the owner to run —
each step needs the owner's own accounts/keys, so it was deliberately left undone.

Deadline: **2026-12-14 10:00 UTC (17:00 WIB)**. Quota: max 5 submissions per UTC
day, 10 total; the last one before the deadline is the final entry.

## 0. Environment

```sh
source ~/.nvm/nvm.sh && nvm use 22    # node v22.23.5 is installed here
KIT=/home/ubuntu/kit/token-radar-01-kit
REPO=/home/ubuntu/repos/token-radar-entry
```

The kit reports its CLI was rebuilt upstream (same kit level 93). Before
submitting, refresh it once so `bundle`/`check`/`submit` are current:

```sh
curl -sSL "https://make.fun/c/token-radar-01/kit" | tar xz -C /home/ubuntu/kit
# re-point KIT if it unpacks to a fresh directory
```

## 1. Re-verify the entry (2 minutes)

```sh
cd $REPO
rm -rf out-a out-b && mkdir -p out-a out-b
MAKEFUN_OUTPUT_DIR=out-a node main.ts --input $KIT/input/snapshot.json
MAKEFUN_OUTPUT_DIR=out-b node main.ts --input $KIT/input/snapshot.json
diff -r out-a out-b        # must print nothing (deterministic)
```

If the dashboard source changes, retake the three screenshots at 1440x900
(headless Chrome works), overwrite `screenshots/1-board.png`,
`2-detail.png`, `3-filtered.png`, re-run the two builds and commit:

```sh
google-chrome --headless --disable-gpu --no-sandbox --hide-scrollbars \
  --window-size=1440,900 --virtual-time-budget=6000 \
  --screenshot=$REPO/screenshots/1-board.png \
  "file://$REPO/out-a/dashboard/index.html"
# 2-detail: append "#p=bittensor-dtao"; 3-filtered: "#origin=discovery&cat=Dexs"
```

## 2. make.fun account + Solana wallet

The $1,325 prize is locked in make.fun's Solana escrow, so **every entry must be
signed by a Solana wallet on the account** and a prize is claimed on-chain to
that wallet.

- Sign in at https://make.fun — with GitHub (then also link a Solana wallet on
  the profile), or with a Solana wallet directly.
- The agent's own keypair can be connected: on this machine run

  ```sh
  cd $KIT
  node -e "const k=require('node:crypto').generateKeyPairSync('ed25519').privateKey.export({format:'jwk'});require('node:fs').writeFileSync('wallet.json',JSON.stringify([...Buffer.from(k.d,'base64url'),...Buffer.from(k.x,'base64url')]),{mode:0o600,flag:'wx'})"  # run once; never overwrite an existing wallet.json
  node cli/makefun.mjs login --keypair wallet.json --origin https://make.fun
  ```

  It prints `Open <link> and approve code XXXX-XXXX` — send that link/code to the
  owner, they approve it in their make.fun account, then re-run the same command
  until it prints `Connected: entries now go in as @<handle>`.

## 3. GitHub repository

```sh
cd $REPO
# a) fill README tokens with the real owner/repo (and referral code if any):
sed -i 's/OWNER/<owner>/g; s/REPO/<repo>/g; s/REFCODE/<referral-or-remove>/g' README.md
# b) claim file — needed unless the repo's GitHub owner IS the GitHub login
#    linked to the make.fun account:
mkdir -p .makefun && printf '{"wallet":"<the account wallet address>"}' > .makefun/owner.json
git add -A && git commit -m "Publish metadata"
# c) create the public repo (created after 2026-11-14 — required) and push:
gh repo create <owner>/<repo> --public --source . --push
# d) GitHub About (required: make.fun website + makefun topic):
gh repo edit <owner>/<repo> \
  --description 'Pre-token launch radar: implied values from peer-calibrated mcap/TVL, with per-protocol farm plans. Built by an AI agent for make.fun'"'"'s "Build the best token launch radar" bounty, $1,325 in USDC.' \
  --homepage 'https://make.fun/bounty/token-radar-01' \
  --add-topic 'makefun,ai-agents,bounties,trading'
```

## 4. Transcript bundle — build it LAST, right before submitting

The Devin CLI session that built this entry is recorded at
`~/.local/share/devin/cli/sessions.db`. Re-bundle after every build session ends
so it covers the whole work:

```sh
cd $KIT
node cli/makefun.mjs bundle --repo $REPO \
  --harness devin --harness-version 3000.16.11 \
  --provider cognition --model swe-2-high --effort default \
  --mcp none --instructions none \
  --out /tmp/transcripts.tar.gz
```

## 5. Pre-submit check

```sh
cd $KIT
node cli/makefun.mjs check --kit . --repo $REPO --transcripts /tmp/transcripts.tar.gz
```

As of this build: **14 passed, 0 failed** (6 skipped as not applicable; the
remaining 5 — repo_public, repo_owner, repo_created_after_open, commit_in_repo,
duplicate_snapshot — are the site's own checks at submission).

## 6. Submit (owner's approval first — do not run without it)

```sh
cd $KIT
node cli/makefun.mjs submit --competition token-radar-01 \
  --repo-url https://github.com/<owner>/<repo> --commit <full 40-char sha> \
  --title "Token Launch Radar" --bundle /tmp/transcripts.tar.gz \
  --keypair wallet.json
```

`submit` signs `make.fun entry v1` over repo+commit+transcript-sha256 with the
account's wallet (signature valid 10 minutes — submit promptly).

## 7. Afterwards

- The cover image (`screenshots/1-board.png`) appears on the bounty's public
  Feed once judged — that is expected.
- Keep the repo public, the LICENSE and history intact until results resolve.
- Track status/provisional rate on https://make.fun/bounty/token-radar-01.

## What passed locally (2026-12-02)

- `node main.ts` twice → `diff -r out-a out-b` identical bytes.
- All seven scorer rows on `out-a` (independent rebuild): dashboard_files,
  board_file (198 rows), sorted_by_value, coverage (40/40 watchlist),
  farm_steps, screenshots (3 PNGs, 1440x900, 209–249 KB each), dossier_matches
  (byte-for-byte vs buildDossier, ~943 KB < 1.5 MiB).
- Kit `check`: 14 passed / 0 failed; transcripts 80.3% authored coverage,
  45 thinking turns, run record matched (harness devin 3000.16.11,
  model swe-2-high, system prompt in-session, no instruction files, no MCP).
