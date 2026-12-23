// 由 `opennextjs-cloudflare build` 生成
// @ts-ignore 构建前不存在
import { default as handler } from '../.open-next/worker.js';

type Env = Record<string, unknown> & {
  NEXTAUTH_URL?: string;
  CRON_TICK_SECRET?: string;
  FLOW_WORKER_SECRET?: string;
};

type Ctx = { waitUntil(promise: Promise<unknown>): void; passThroughOnException(): void };

/** 内部路由由密钥保护，直接调用本 Worker 的处理函数，不经过公网 */
async function callInternal(
  path: string,
  header: string,
  secret: string | undefined,
  env: Env,
  ctx: Ctx,
): Promise<void> {
  if (!secret) {
    console.warn(`[cron] ${path} 未执行：缺少对应的密钥`);
    return;
  }
  const url = new URL(path, env.NEXTAUTH_URL || 'https://internal.invalid');
  const res: Response = await handler.fetch(
    new Request(url, { method: 'POST', headers: { [header]: secret } }),
    env,
    ctx,
  );
  await res.arrayBuffer();
  if (!res.ok) console.error(`[cron] ${path} 返回 ${res.status}`);
}

export default {
  fetch: handler.fetch,

  async scheduled(_controller: unknown, env: Env, ctx: Ctx): Promise<void> {
    const results = await Promise.allSettled([
      callInternal('/api/internal/cron/tick', 'x-cron-tick-secret', env.CRON_TICK_SECRET, env, ctx),
      callInternal(
        '/api/internal/flow-queue/worker',
        'x-flow-worker-secret',
        env.FLOW_WORKER_SECRET,
        env,
        ctx,
      ),
    ]);
    for (const r of results) {
      if (r.status === 'rejected') console.error('[cron] 执行失败', r.reason);
    }
  },
};
