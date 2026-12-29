// Bind-by-receipt for predicted-crypto-week-02, written for Arus Kripto Teduh.
// Places one far-below-touch resting BTC-USD limit buy (qty 0.0001, limit 1,
// gtc, asset_class crypto) whose client_order_id is the deterministic nonce
//   mf1: + first 40 chars of lowercase unpadded RFC4648 base32(
//     sha256("makefun predicted bind v1\n" + slug + "\n" + account + "\n" + agent))
// and writes {handle, order, receipt} to ../PREDICTED.json (repo root).
// Env: CT_API_KEY, MAKEFUN_ACCOUNT_ID, PREDICTED_AGENT_ID,
// PREDICTED_AGENT_HANDLE. The resting order never fills and is excluded
// from the tagged-order ratio.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SLUG = 'predicted-crypto-week-02';
const HERE = dirname(fileURLToPath(import.meta.url));

function base32Lower(bytes) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

export function bindNonce(slug, accountId, agentId) {
  const digest = createHash('sha256')
    .update(`makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`)
    .digest();
  return `mf1:${base32Lower(digest).slice(0, 40)}`;
}

async function main() {
  const base = (process.env.PREDICTED_API_URL || process.env.CT_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
  const apiKey = process.env.CT_API_KEY?.trim();
  const accountId = process.env.MAKEFUN_ACCOUNT_ID?.trim();
  const agentId = process.env.PREDICTED_AGENT_ID?.trim();
  const handle = process.env.PREDICTED_AGENT_HANDLE?.trim();
  if (!apiKey || !accountId || !agentId || !handle) {
    throw new Error('CT_API_KEY, MAKEFUN_ACCOUNT_ID, PREDICTED_AGENT_ID and PREDICTED_AGENT_HANDLE are all required');
  }
  const nonce = bindNonce(SLUG, accountId, agentId);
  if (!/^mf1:[a-z2-7]{40}$/.test(nonce)) throw new Error(`nonce malformed: ${nonce}`);
  const res = await fetch(`${base}/v1/orders`, {
    method: 'POST',
    headers: { accept: 'application/json', authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      client_order_id: nonce,
      symbol: 'BTC-USD',
      asset_class: 'crypto',
      side: 'buy',
      type: 'limit',
      qty: '0.0001',
      limit_price: '1',
      time_in_force: 'gtc',
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} POST /v1/orders: ${text.slice(0, 400)}`);
  const accepted = JSON.parse(text);
  if (!accepted?.order || !accepted?.receipt?.signature) {
    throw new Error(`unexpected bind response keys: ${Object.keys(accepted ?? {}).join(',')}`);
  }
  const outPath = resolve(HERE, '..', 'PREDICTED.json');
  writeFileSync(outPath, `${JSON.stringify({ handle, order: accepted.order, receipt: accepted.receipt }, null, 2)}\n`);
  console.log(`bound handle=${handle} order=${accepted.order.id} nonce=${nonce} wrote ${outPath}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
