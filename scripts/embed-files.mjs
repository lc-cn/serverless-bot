/**
 * Workers 没有项目文件系统：把 migrations/*.sql 和 docs/**\/*.md 写进一个模块，运行时直接导入。
 * `pnpm embed` 更新；`pnpm embed --check` 只检查是否已同步。
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(root, 'src/generated/embedded-files.ts');

function collect(dir, ext, recursive) {
  return readdirSync(join(root, dir), { withFileTypes: true, recursive })
    .filter((e) => e.isFile() && e.name.endsWith(ext) && !e.name.startsWith('.'))
    .map((e) => relative(join(root, dir), join(e.parentPath, e.name)).split(sep).join('/'))
    .sort()
    .map((name) => [name, readFileSync(join(root, dir, name), 'utf8').replace(/\r\n/g, '\n')]);
}

const render = (name, entries) =>
  `export const ${name}: Record<string, string> = ${JSON.stringify(Object.fromEntries(entries), null, 2)};\n`;

const output = [
  '// 由 scripts/embed-files.mjs 生成，不要手改。修改 migrations/ 或 docs/ 后运行 `pnpm embed`。\n',
  render('EMBEDDED_SQLITE_MIGRATIONS', collect('migrations', '.sql', false)),
  render('EMBEDDED_DOCS', collect('docs', '.md', true)),
].join('\n');

if (process.argv.includes('--check')) {
  if (readFileSync(target, 'utf8') !== output) {
    console.error('src/generated/embedded-files.ts 与 migrations/ 或 docs/ 不一致，请运行 pnpm embed');
    process.exit(1);
  }
} else {
  writeFileSync(target, output);
}
