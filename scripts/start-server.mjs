/**
 * 自建部署的启动入口：在同一个进程里运行 Next.js，并每分钟触发一次定时任务和异步队列，
 * 作用与 `cloudflare/worker.ts` 里的 Cron 相同，不需要另配 crontab。
 */
const TICK_MS = 60_000;
const origin = `http://127.0.0.1:${process.env.PORT || 3000}`;
const running = new Set();

const jobs = [
  // 到期的任务先占用再执行，重叠触发也只跑一次；上一轮没跑完时不挡住其他任务
  { path: '/api/internal/cron/tick', header: 'x-cron-tick-secret', env: 'CRON_TICK_SECRET', overlap: true },
  { path: '/api/internal/flow-queue/worker', header: 'x-flow-worker-secret', env: 'FLOW_WORKER_SECRET' },
];

async function trigger({ path, header, env, overlap }) {
  if (!overlap && running.has(path)) return;
  running.add(path);
  try {
    const res = await fetch(origin + path, { method: 'POST', headers: { [header]: process.env[env] } });
    await res.arrayBuffer();
    if (!res.ok) console.error(`[cron] ${path} 返回 ${res.status}`);
  } catch (error) {
    console.error(`[cron] ${path} 执行失败`, error);
  } finally {
    running.delete(path);
  }
}

// 进程一直在，可以和 QQ、Discord 保持长连接（src/lib/bots/gateway-socket.ts）
process.env.LONG_RUNNING = '1';

await import('./server.js');

for (const job of jobs) {
  if (process.env[job.env]) setInterval(() => void trigger(job), TICK_MS).unref();
  else console.warn(`[cron] ${job.path} 不会执行：缺少 ${job.env}`);
}
