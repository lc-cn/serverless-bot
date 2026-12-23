/** OpenNext 会把 .env* 的内容写进构建产物。构建前拦下，密钥只通过 wrangler secret 提供。 */
import { readdirSync } from 'node:fs';

const found = readdirSync('.').filter((f) => f.startsWith('.env') && f !== '.env.example');
if (found.length) {
  console.error(`请先移走 ${found.join('、')}：其中的内容会被写进构建产物。本地预览的密钥放在 .dev.vars。`);
  process.exit(1);
}
