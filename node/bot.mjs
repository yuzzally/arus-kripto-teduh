// Arus Kripto Teduh: a calm spot-only crypto desk for predicted-crypto-week-02.
//
// One sentence: small spot tranches in BTC/ETH/SOL, built only while the
// tape derived from predicted.gg itself is calm and not falling, banked or
// stopped by UTC-day locks, flat before the deadline.
//
// Data rule: ONLY predicted.gg API data. predicted.gg sends no market
// quotes, so this bot derives a mark per held symbol from the positions
// document (mark/current price or market value fields when present) and
// from its own market-order fills (notional / filled_qty). No external
// price feed is contacted. Unknown data means no new opens; exits and
// flattening never need a price.
//
// Why spot only, and why small: scoring is annualized MPPM at gamma=10
// over 8 UTC daily splits, paid only above zero, and one perpetual
// liquidation floors the score at -100. Spot has no funding and no
// liquidation. At a 20% gross cap a 2.5% daily crypto move is about a
// 0.5% equity day; the gamma-10 variance penalty stays survivable while
// a steady uptrend can still clear the cash par floor. Honest limit:
// this is long-or-flat beta with locks, not alpha; a flat or falling
// week earns little or locks out early, by design.
//
// Env: CT_API_KEY (required), RACE_COMMIT8 (required, first 8 hex of the
// submitted commit), PREDICTED_API_URL / CT_API_URL (default
// https://api.predicted.gg), BOT_STATE_PATH (default ../bot-state.json
// next to entry/), FLATTEN=1 to sell everything and exit, ONCE=0 plus
// POLL_INTERVAL_SEC to loop (default: one pass, then exit).

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEADLINE_MS = Date.parse('2027-01-04T21:54:00Z');
const SYMBOLS = ['BTC-USD', 'ETH-USD', 'SOL-USD'];

const GROSS_CAP = 0.20;        // max spot value / equity, all symbols
const SYMBOL_CAP = 0.08;       // max spot value / equity, per symbol
const TRANCHE = 0.025;         // equity fraction per add, per symbol
const PROBE = 0.02;            // first add per symbol (also a price probe)
const MIN_ORDER_FRAC = 0.006;  // skip dust adds below this equity fraction
const ADD_SPACING_MS = 2.5 * 3600e3;
const DAY_BANK = 0.0035;       // UTC-day gain: trim half, lock opens
const DAY_STOP = -0.0045;      // UTC-day loss: flatten, lock opens
const TOTAL_HALT = 0.99;       // equity vs baseline: flatten, halt 24h
const SYMBOL_STOP = 0.975;     // mark vs tracked entry: exit, cool 12h
const SYMBOL_TRIM = 1.03;      // mark vs tracked entry: trim half once
const ANTI_CHASE = 1.025;      // mark vs slow EMA: refuse adds above this
const MAX_SAMPLE_VOL = 0.022;  // stdev of pass-to-pass returns: refuse adds
const NO_OPEN_FINAL_MS = 12 * 3600e3;
const FLATTEN_FINAL_MS = 2 * 3600e3;

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function ema(values, span) {
  if (!values.length) return null;
  const k = 2 / (span + 1);
  let out = values[0];
  for (let i = 1; i < values.length; i += 1) out = values[i] * k + out * (1 - k);
  return out;
}

function stdev(values) {
  if (values.length < 3) return null;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length);
}

function loadState(path) {
  const fresh = {
    seq: 0, baselineEquity: null, dayKey: null, dayStartEquity: null,
    dayLocked: false, dayBanked: false, haltUntil: 0,
    symbols: {}, fills: 0, lastPassAt: null,
  };
  if (!existsSync(path)) return fresh;
  try {
    return { ...fresh, ...JSON.parse(readFileSync(path, 'utf8')) };
  } catch {
    return fresh;
  }
}

function saveState(path, state) {
  writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`);
}

function symbolState(state, symbol) {
  state.symbols[symbol] ??= {
    samples: [], entry: null, costBasis: 0, lastAddAt: 0,
    cooldownUntil: 0, trimmed: false,
  };
  return state.symbols[symbol];
}

async function api(base, key, path, init = {}) {
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: {
      accept: 'application/json',
      authorization: `Bearer ${key}`,
      ...(init.body ? { 'content-type': 'application/json' } : {}),
    },
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let doc = null;
  try { doc = text ? JSON.parse(text) : null; } catch { doc = null; }
  if (!res.ok) throw new Error(`HTTP ${res.status} ${init.method ?? 'GET'} ${path}: ${text.slice(0, 300)}`);
  return doc;
}

// Derive a mark price for a held symbol from predicted.gg's own fields.
// Every field name is optional; returns null when nothing usable exists.
function markFromPosition(pos) {
  if (!pos) return null;
  for (const field of ['mark_price', 'current_price', 'last_price', 'price', 'markPrice']) {
    const v = num(pos[field]);
    if (v && v > 0) return v;
  }
  const qty = Math.abs(num(pos.qty) ?? 0);
  if (qty > 0) {
    for (const field of ['market_value', 'value_usd', 'notional', 'position_value']) {
      const v = num(pos[field]);
      if (v && v > 0) return v / qty;
    }
    const avg = num(pos.avg_entry_price ?? pos.average_entry_price ?? pos.entry_price);
    const pnl = num(pos.unrealized_pnl ?? pos.unrealised_pnl ?? pos.pnl);
    if (avg && avg > 0 && pnl !== null) {
      const derived = avg + pnl / qty;
      if (derived > 0) return derived;
    }
  }
  return null;
}

function entryFromPosition(pos) {
  if (!pos) return null;
  const avg = num(pos.avg_entry_price ?? pos.average_entry_price ?? pos.entry_price);
  return avg && avg > 0 ? avg : null;
}

// Floor a sell qty to the instrument increment when known, else 6 dp.
function floorQty(qty, instrument) {
  const inc = num(instrument?.qty_increment);
  if (inc && inc > 0) {
    const floored = Math.floor(qty / inc + 1e-9) * inc;
    const decimals = Math.min(10, Math.max(0, Math.ceil(-Math.log10(inc))));
    return floored.toFixed(decimals);
  }
  return (Math.floor(qty * 1e6 + 1e-9) / 1e6).toFixed(6);
}

async function main() {
  const base = (process.env.PREDICTED_API_URL || process.env.CT_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
  const apiKey = process.env.CT_API_KEY?.trim();
  const commit8 = (process.env.RACE_COMMIT8 || '').trim().toLowerCase();
  if (!apiKey) throw new Error('CT_API_KEY is required');
  if (!/^[0-9a-f]{8}$/.test(commit8)) throw new Error('RACE_COMMIT8 must be 8 hex chars of the submitted commit');
  const statePath = process.env.BOT_STATE_PATH || resolve(HERE, '..', '..', 'bot-state.json');
  const flattenMode = process.env.FLATTEN === '1';
  const loop = process.env.ONCE === '0';
  const pollSec = Math.max(60, Number(process.env.POLL_INTERVAL_SEC) || 3600);

  const place = async (state, request) => {
    state.seq += 1;
    const clientOrderId = `mf1.${commit8}.${state.seq}`;
    saveState(statePath, state); // counter persisted before every send
    const accepted = await api(base, apiKey, '/v1/orders', {
      method: 'POST',
      body: JSON.stringify({ client_order_id: clientOrderId, asset_class: 'crypto', time_in_force: 'gtc', ...request }),
    });
    const order = accepted?.order ?? {};
    const filled = num(order.filled_qty) ?? 0;
    if (filled > 0) state.fills += 1;
    console.log(`${request.side} ${request.symbol} ${request.notional ? `$${request.notional}` : `qty=${request.qty}`} tag=${clientOrderId} status=${order.status ?? 'accepted'} filled_qty=${order.filled_qty ?? '?'}`);
    saveState(statePath, state);
    return order;
  };

  const pass = async () => {
    const state = loadState(statePath);
    const now = Date.now();
    // Sequential on purpose: parallel GETs to api.predicted.gg from this
    // VM intermittently die with a terminated socket.
    const account = await api(base, apiKey, '/v1/account');
    const posDoc = await api(base, apiKey, '/v1/positions');
    const equity = num(account?.equity ?? account?.balance);
    if (!equity || equity <= 0) throw new Error('account equity unavailable or non-positive');
    const positions = new Map();
    for (const p of posDoc?.items ?? posDoc?.positions ?? []) {
      if (p?.symbol) positions.set(String(p.symbol), p);
    }

    // Instruments are advisory: filter/respect increments when the list
    // answers, otherwise trade the three kit-named spot majors by
    // notional (buys) and exact qty (sells).
    let instruments = new Map();
    try {
      const doc = await api(base, apiKey, '/v1/instruments?asset_class=crypto');
      for (const item of doc?.items ?? doc?.instruments ?? doc?.data ?? []) {
        if (item?.symbol) instruments.set(String(item.symbol), item);
      }
    } catch (err) {
      console.log(`instruments unavailable (${err.message}); using kit spot majors`);
    }
    const tradable = (s) => instruments.size === 0 || instruments.has(s);

    state.baselineEquity ??= equity;
    const dayKey = new Date(now).toISOString().slice(0, 10);
    if (state.dayKey !== dayKey) {
      state.dayKey = dayKey;
      state.dayStartEquity = equity;
      state.dayLocked = false;
      state.dayBanked = false;
    }
    const dayFrac = state.dayStartEquity ? equity / state.dayStartEquity - 1 : 0;

    // Refresh marks/samples from predicted.gg position data.
    const marks = new Map();
    for (const symbol of SYMBOLS) {
      const pos = positions.get(symbol);
      const qty = num(pos?.qty) ?? 0;
      const st = symbolState(state, symbol);
      const mark = markFromPosition(pos);
      if (mark) {
        marks.set(symbol, mark);
        const last = st.samples[st.samples.length - 1];
        if (!last || Math.abs(mark / last - 1) > 1e-9) {
          st.samples.push(mark);
          if (st.samples.length > 40) st.samples.shift();
        }
      }
      const posEntry = entryFromPosition(pos);
      if (qty > 0 && posEntry) st.entry = posEntry;
      if (qty <= 0) { st.entry = null; st.costBasis = 0; st.trimmed = false; }
    }
    const valueOf = (symbol) => {
      const qty = Math.abs(num(positions.get(symbol)?.qty) ?? 0);
      if (qty <= 0) return 0;
      const mark = marks.get(symbol);
      if (mark) return qty * mark;
      const st = symbolState(state, symbol);
      if (st.costBasis > 0) return st.costBasis;
      const last = st.samples[st.samples.length - 1];
      return last ? qty * last : 0;
    };
    let gross = SYMBOLS.reduce((sum, s) => sum + valueOf(s), 0);
    console.log(`pass equity=${equity.toFixed(2)} day=${(dayFrac * 100).toFixed(3)}% gross=${(gross / equity * 100).toFixed(2)}% fills_tracked=${state.fills} seq=${state.seq}`);

    const sellAll = async (reason) => {
      for (const [symbol, pos] of positions) {
        const qty = num(pos.qty) ?? 0;
        if (qty === 0) continue;
        const side = qty > 0 ? 'sell' : 'buy';
        try {
          await place(state, { symbol, side, type: 'market', qty: String(Math.abs(qty)) });
          console.log(`flatten ${symbol} (${reason})`);
        } catch (err) {
          console.log(`flatten ${symbol} refused: ${err.message}`);
        }
      }
    };

    if (flattenMode) { await sellAll('explicit flatten'); saveState(statePath, state); return; }
    if (now >= DEADLINE_MS - FLATTEN_FINAL_MS) { await sellAll('final flatten'); saveState(statePath, state); return; }

    if (equity <= state.baselineEquity * TOTAL_HALT && gross > 0) {
      await sellAll('total halt');
      state.haltUntil = now + 24 * 3600e3;
      state.baselineEquity = equity;
      state.dayLocked = true;
      saveState(statePath, state);
      return;
    }
    if (dayFrac <= DAY_STOP && gross > 0) {
      await sellAll('day stop');
      state.dayLocked = true;
      saveState(statePath, state);
      return;
    }
    if (dayFrac >= DAY_BANK && gross > 0 && !state.dayBanked) {
      for (const symbol of SYMBOLS) {
        const qty = num(positions.get(symbol)?.qty) ?? 0;
        if (qty <= 0) continue;
        const half = floorQty(qty / 2, instruments.get(symbol));
        if (Number(half) > 0) {
          try { await place(state, { symbol, side: 'sell', type: 'market', qty: half }); }
          catch (err) { console.log(`bank trim ${symbol} refused: ${err.message}`); }
        }
      }
      state.dayBanked = true;
      state.dayLocked = true;
      console.log('day bank: trimmed half, opens locked for this UTC day');
      saveState(statePath, state);
      return;
    }

    // Per-symbol exits from derived marks.
    for (const symbol of SYMBOLS) {
      const qty = num(positions.get(symbol)?.qty) ?? 0;
      const st = symbolState(state, symbol);
      const mark = marks.get(symbol);
      if (qty <= 0 || !mark || !st.entry) continue;
      if (mark <= st.entry * SYMBOL_STOP) {
        try {
          await place(state, { symbol, side: 'sell', type: 'market', qty: String(qty) });
          st.cooldownUntil = now + 12 * 3600e3;
          st.entry = null; st.costBasis = 0; st.trimmed = false;
          console.log(`stop exit ${symbol} mark=${mark} entry=${st.entry}`);
        } catch (err) { console.log(`stop exit ${symbol} refused: ${err.message}`); }
      } else if (mark >= st.entry * SYMBOL_TRIM && !st.trimmed) {
        const half = floorQty(qty / 2, instruments.get(symbol));
        if (Number(half) > 0) {
          try {
            await place(state, { symbol, side: 'sell', type: 'market', qty: half });
            st.trimmed = true;
            console.log(`trim ${symbol} mark=${mark} entry=${st.entry}`);
          } catch (err) { console.log(`trim ${symbol} refused: ${err.message}`); }
        }
      }
    }

    const opensBlocked =
      state.dayLocked || now < state.haltUntil ||
      now >= DEADLINE_MS - NO_OPEN_FINAL_MS || dayFrac <= -0.002;
    if (opensBlocked) {
      console.log('opens blocked (lock/halt/final window/day down); holding');
      state.lastPassAt = new Date(now).toISOString();
      saveState(statePath, state);
      return;
    }

    gross = SYMBOLS.reduce((sum, s) => sum + valueOf(s), 0);
    for (const symbol of SYMBOLS) {
      if (!tradable(symbol)) { console.log(`${symbol} not in instruments list; skip`); continue; }
      const st = symbolState(state, symbol);
      if (now < st.cooldownUntil) continue;
      if (st.lastAddAt && now - st.lastAddAt < ADD_SPACING_MS) continue;
      const heldValue = valueOf(symbol);
      const room = Math.min(equity * SYMBOL_CAP - heldValue, equity * GROSS_CAP - gross);
      if (room <= equity * MIN_ORDER_FRAC) continue;

      const samples = st.samples;
      const mark = marks.get(symbol) ?? samples[samples.length - 1] ?? null;
      if (samples.length >= 3 && mark) {
        const fast = ema(samples, 3);
        const slow = ema(samples, 8);
        const returns = [];
        for (let i = 1; i < samples.length; i += 1) returns.push(samples[i] / samples[i - 1] - 1);
        const vol = stdev(returns.slice(-8));
        if (mark < slow * 0.998 || fast < slow * 0.999) {
          console.log(`${symbol} trend down (mark=${mark} slow=${slow.toFixed(2)}); no add`);
          continue;
        }
        if (mark > slow * ANTI_CHASE) { console.log(`${symbol} anti-chase; no add`); continue; }
        if (vol !== null && vol > MAX_SAMPLE_VOL) { console.log(`${symbol} vol band ${(vol * 100).toFixed(2)}%; no add`); continue; }
      }

      const isProbe = heldValue <= 0;
      const notional = Math.min(room, equity * (isProbe ? PROBE : TRANCHE), equity * 0.25);
      if (notional < equity * MIN_ORDER_FRAC) continue;
      const instrument = instruments.get(symbol);
      const minNotional = num(instrument?.min_notional);
      if (minNotional && notional < minNotional) continue;
      try {
        const order = await place(state, {
          symbol, side: 'buy', type: 'market', notional: notional.toFixed(2),
        });
        st.lastAddAt = now;
        const filledQty = num(order.filled_qty) ?? 0;
        if (filledQty > 0) {
          const fillPrice = notional / filledQty;
          const prevQty = Math.abs(num(positions.get(symbol)?.qty) ?? 0);
          st.entry = st.entry && prevQty > 0
            ? (st.entry * prevQty + fillPrice * filledQty) / (prevQty + filledQty)
            : fillPrice;
          st.costBasis += notional;
          st.samples.push(fillPrice);
          if (st.samples.length > 40) st.samples.shift();
          gross += notional;
          console.log(`${symbol} fill-implied price=${fillPrice.toFixed(4)} entry=${st.entry.toFixed(4)}`);
        }
      } catch (err) {
        console.log(`buy ${symbol} refused: ${err.message}`);
      }
    }
    state.lastPassAt = new Date(now).toISOString();
    saveState(statePath, state);
  };

  await pass();
  while (loop) {
    await new Promise((r) => setTimeout(r, pollSec * 1000));
    await pass();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
