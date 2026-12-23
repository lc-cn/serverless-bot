import { execFileSync } from 'node:child_process';
import { it } from 'vitest';

it('嵌入的迁移和文档与源文件一致（不一致时运行 pnpm embed）', () => {
  execFileSync('node', ['scripts/embed-files.mjs', '--check'], { stdio: 'pipe' });
});
