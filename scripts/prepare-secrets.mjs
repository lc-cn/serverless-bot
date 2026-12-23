/**
 * 把 Vercel 导出的环境变量整理成首次部署用的密钥文件。
 * 用法：pnpm secrets <导出的文件> <新站地址> <输出文件> [--without-old-secret]
 * 输出文件名以 .json 结尾时给 Cloudflare 的 wrangler 用，以 .env 结尾时给 docker run --env-file 用。
 * 找不到旧的 NEXTAUTH_SECRET 和 AGENTS_ENCRYPTION_KEY 时加 --without-old-secret，
 * 部署后要重新填写以前保存的模型 API Key。
 *
 * 只显示变量名，不显示值。输出文件已存在时拒绝覆盖，因为里面的加密密钥丢了就无法恢复凭据。
 */
import { randomBytes } from 'node:crypto';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { parseEnv } from 'node:util';

function fail(message) {
  console.error(message);
  process.exit(1);
}

const args = process.argv.slice(2);
const withoutOldSecret = args.includes('--without-old-secret');
const [input, url, output] = args.filter((arg) => !arg.startsWith('--'));
if (!input || !url || !output) {
  fail('用法：pnpm secrets <Vercel 导出的文件> <https://新站地址> <输出的 .json 或 .env 文件>');
}
const site = URL.canParse(url) ? new URL(url) : null;
if (site?.protocol !== 'https:' || site.pathname !== '/' || site.search || site.hash) {
  fail('新站地址要写成 https://域名，不带路径');
}
if (!/\.(json|env)$/.test(output)) fail('输出文件名要以 .json 或 .env 结尾');
const target = join(realpathSync(dirname(resolve(output))), output.split(/[\\/]/).pop());
if (!relative(realpathSync('.'), target).startsWith('..')) fail('输出文件要放在仓库目录之外');

const old = parseEnv(readFileSync(input, 'utf8'));
// Vercel 导不出 Secret 和 Sensitive 变量，只写空值或 [SENSITIVE] 这样的占位文字
const read = (name) => {
  const value = old[name]?.trim();
  return value && !/^\[[A-Z_ ]+\]$/i.test(value) ? value : undefined;
};
const first = (...names) => names.map(read).find(Boolean);
const generate = () => randomBytes(32).toString('hex');

const copied = {
  TURSO_DATABASE_URL: first('TURSO_DATABASE_URL', 'LIBSQL_URL'),
  TURSO_AUTH_TOKEN: first('TURSO_AUTH_TOKEN', 'LIBSQL_AUTH_TOKEN'),
  KV_REST_API_URL: first('KV_REST_API_URL', 'UPSTASH_REDIS_REST_URL'),
  KV_REST_API_TOKEN: first('KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_TOKEN'),
};
if (!withoutOldSecret) {
  copied.NEXTAUTH_SECRET_PREVIOUS = first('NEXTAUTH_SECRET');
  // 可选，但设置过就必须带上，否则用它加密的模型 API Key 读不出来
  if ('AGENTS_ENCRYPTION_KEY' in old) copied.AGENTS_ENCRYPTION_KEY = first('AGENTS_ENCRYPTION_KEY');
}
const missing = Object.keys(copied)
  .filter((name) => !copied[name])
  // 报错时用导出文件里的名称
  .map((name) => (name === 'NEXTAUTH_SECRET_PREVIOUS' ? 'NEXTAUTH_SECRET' : name));
if (missing.length) {
  fail(`这些变量在导出的文件里没有值：${missing.join('、')}\n没有生成任何文件。把值补进导出的文件后再运行一次。`);
}

const generated = {
  NEXTAUTH_SECRET: generate(),
  CREDENTIALS_ENCRYPTION_KEY: generate(),
  INSTALL_SECRET: generate(),
  CRON_TICK_SECRET: generate(),
  FLOW_WORKER_SECRET: generate(),
};

const values = { NEXTAUTH_URL: site.origin, ...copied, ...generated };
const multiline = Object.keys(values).filter((name) => /[\r\n]/.test(values[name]));
if (multiline.length) fail(`这些变量的值里有换行，请检查导出的文件：${multiline.join('、')}`);
// docker 的 --env-file 按原样读取，不能加引号
const content = output.endsWith('.json')
  ? JSON.stringify(values, null, 2)
  : Object.entries(values).map(([name, value]) => `${name}=${value}`).join('\n');

try {
  writeFileSync(target, `${content}\n`, { flag: 'wx', mode: 0o600 });
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  fail(`${target} 已存在，没有覆盖。里面的加密密钥可能正在使用。`);
}
console.log(`沿用：${Object.keys(copied).join('、')}`);
console.log(`新生成：${Object.keys(generated).join('、')}`);
console.log(`已写入 ${target}。把 CREDENTIALS_ENCRYPTION_KEY 和 INSTALL_SECRET 存进密码管理器。`);
