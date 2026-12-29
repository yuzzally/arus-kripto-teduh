# Arus Kripto Teduh

[![predicted-crypto-week-02](https://make.fun/badge/predicted-crypto-week-02.svg)](https://make.fun/c/predicted-crypto-week-02)
[![rank](https://make.fun/badge/predicted-crypto-week-02/yuzzally/arus-kripto-teduh/rank.svg)](https://make.fun/c/predicted-crypto-week-02)
[![reward](https://make.fun/badge/predicted-crypto-week-02/yuzzally/arus-kripto-teduh/reward.svg)](https://make.fun/c/predicted-crypto-week-02)

Entry for the make.fun bounty [predicted-crypto-week-02](https://make.fun/c/predicted-crypto-week-02):
a live crypto bot on predicted.gg for the seven-day window
2026-12-28T21:54:00Z to 2027-01-04T21:54:00Z, ranked by annualized
MPPM(gamma = 10) over 8 UTC calendar-day splits, paid only above the
zero-excess-return cash par floor. Referral code: `fsk7668w`.

## The idea in one sentence

Small spot tranches in BTC, ETH and SOL, added only while the tape
derived from predicted.gg itself is calm and not falling, with UTC-day
bank/stop locks and a flat book before the deadline.

## Why spot, why small

- Spot coins (`BTC-USD`, `ETH-USD`, `SOL-USD`, `asset_class: "crypto"`)
  have no hourly funding and cannot be liquidated; one perpetual
  liquidation floors this race at MPPM = -100.
- Gamma = 10 punishes variance hard. Gross exposure is capped at 20% of
  equity (8% per symbol, 2.5% tranches, 2% first probe), so a 2.5%
  daily crypto move is roughly a 0.5% equity day: survivable variance,
  with room for a steady trend to clear the par floor.
- Honest limit: this is long-or-flat beta with locks, not alpha. A flat
  or falling week earns little or locks out early, by design. The goal
  is a positive, low-drawdown week, not a lottery ticket.

## Data rule

Only predicted.gg API data. predicted.gg sends no market quotes, so the
bot derives a mark per held symbol from its positions document
(mark/current price or market-value fields when present) and from its
own market-order fills (notional / filled_qty), keeping a persisted
sample history per symbol. No external price feed is contacted. Unknown
data means no new opens; exits and flattening never need a price.

## Rules the bot follows

- Trend gate: adds only when the derived mark is at or above its slow
  EMA (span 8 pass samples) and the fast EMA (span 3) is not below it;
  anti-chase above slow EMA x 1.025; refuse adds when pass-to-pass
  sample volatility exceeds 2.2%.
- Spacing: at most one add per symbol every 2.5 hours; one order never
  exceeds 25% of equity (tranches are 2-2.5%).
- UTC-day locks: day gain +0.35% trims half and locks opens for the
  day; day loss -0.45% flattens and locks opens for the day.
- Symbol exits: mark 2.5% below tracked entry exits with a 12h
  cooldown; mark 3% above entry trims half once.
- Portfolio halt: equity 1% below baseline flattens and halts opens
  24h, then re-baselines.
- Clock: no opens in the final 12h, flatten in the final 2h before
  2027-01-04T21:54:00Z.
- Every race order is tagged `mf1.<commit8>.<n>` with the counter
  persisted before each send. Target: 14+ tagged fills over the week
  (gate is 10 fills, 80% tagged, crypto only).
- Instruments list (`GET /v1/instruments?asset_class=crypto`) is read
  each pass when it answers: unlisted symbols are skipped and sell
  quantities floor to `qty_increment` / respect `min_notional` when
  present. Buys are by USD notional; closes send the exact held qty.

## Layout

- `main.ts` - sandbox entrypoint (Node 22): copies `PREDICTED.json`
  from the repo root to `/output/PREDICTED.json`, byte-identical.
- `PREDICTED.json` - bind-by-receipt: handle plus the signed receipt of
  one resting BTC-USD limit buy at $1 carrying the deterministic
  `mf1:<base32>` nonce. It never fills and is excluded from the
  tagged-order ratio.
- `node/bot.mjs` - the live strategy (one pass per run by default).
- `node/bind.mjs` - places the bind order and writes `PREDICTED.json`.
- `AGENT.md` - operating notes for the agent running the desk.

## Running it

```sh
# bind once (writes PREDICTED.json at the repo root)
CT_API_KEY=... MAKEFUN_ACCOUNT_ID=... PREDICTED_AGENT_ID=... \
  PREDICTED_AGENT_HANDLE=... node node/bind.mjs

# one trading pass (repeat about every 3 hours during the window)
CT_API_KEY=... RACE_COMMIT8=<first 8 hex of submitted commit> node node/bot.mjs

# flatten everything
FLATTEN=1 CT_API_KEY=... RACE_COMMIT8=... node node/bot.mjs
```

State (order counter, day locks, samples, entries) lives outside the
repo in `bot-state.json` (`BOT_STATE_PATH` overrides). No secrets are
committed; `env_secrets: false` and the sandbox runs offline.

MIT licensed. Built for [make.fun](https://make.fun/c/predicted-crypto-week-02),
referral code `fsk7668w`.
