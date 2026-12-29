# AGENT.md: Arus Kripto Teduh (predicted-crypto-week-02)

Operating notes for the agent running this desk live on predicted.gg.

## Hard gates to protect

- Fresh agent only: `created_at >= 2026-12-26T18:30:00Z`,
  `pre_window_fills == 0`, custom name (Arus Kripto Teduh) and custom
  avatar kept through the deadline 2027-01-04T21:54:00Z.
- Crypto fills only (`out_of_class_fills == 0`): this bot trades spot
  BTC-USD / ETH-USD / SOL-USD with `asset_class: "crypto"` and nothing
  else. Never place a manual order on this agent outside the bot,
  except the one resting bind order.
- `window_fills >= 10` (target 14+) and at least 80% of accepted orders
  tagged `mf1.<commit8>.<n>`. The counter is persisted in bot-state
  before each send; never reset it, never reuse a client_order_id.
- `complete === true` on the deadline reading (race end + 900s).
- One order adds at most 25% of equity; tranches here are 2-2.5%.

## Cadence

- One pass about every 3 hours during the window. A missed or doubled
  pass is harmless: caps, 2.5h add spacing and day locks bound it.
- Verify at least daily: fills trajectory, tagged share, out-of-class
  0, liquidations 0, avatar_url still present, equity and gross.
- No opens in the final 12h and flatten in the final 2h are automatic
  in the bot; still run an explicit flatten about 1h before the
  deadline and verify the book is empty.
- If fills are below 10 by midweek because trend gates refused adds,
  extra passes after a signal change are the lever; do not loosen caps
  or place untagged/manual orders to chase the gate.

## Data discipline

- Only predicted.gg API data. Marks are derived from the positions
  document and own fills; if a pass logs no marks, the bot still holds
  and exits by day locks, it just adds more cautiously. Check the first
  pass log for which position fields actually carry a mark.
- A refused order is logged, the counter still advances, other symbols
  continue. Read refusals before the next pass; a repeated refusal on
  the same symbol means stop adding to it, not retry harder.

## Secrets

- The agent API key lives outside this repo, mode 600, never printed,
  never committed. `PREDICTED.json` carries only the public handle,
  order and signed receipt.
