// Arus Kripto Teduh sandbox entrypoint (Node 22, standard library only).
// The make.fun sandbox is offline: this only copies the bind receipt file
// PREDICTED.json from the repository root to /output/PREDICTED.json.
// Live trading runs outside the sandbox from node/bot.mjs.
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const sourceDir = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

mkdirSync(outputDir, { recursive: true });
try {
  copyFileSync(join(sourceDir, 'PREDICTED.json'), join(outputDir, 'PREDICTED.json'));
} catch (err) {
  console.error(`could not copy PREDICTED.json from ${sourceDir}: ${(err as Error).message}`);
  process.exit(1);
}
