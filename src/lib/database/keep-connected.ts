import { db, getDatabaseEngine, resolvePrimarySqlConfig } from './db';

/** 远端数据库在连接空闲 5 秒后断开，重新连接要两次往返（Turso 实测，2026-12）；运行时自带的 fetch 空闲 4 秒也会断 */
const EVERY_MS = 2_500;
/** 一条消息同时读写的大约就这么多，各用一条连接 */
const CONNECTIONS = 6;
/** 对方看完回复再说下一句的时间 */
const KEEP_FOR_MS = 2 * 60_000;

/** 启动代码和接口是分开打包的，放在全局才是同一份 */
const state = ((globalThis as { __dbKeepConnected?: { until: number; timer?: ReturnType<typeof setInterval>; busy: boolean } }).__dbKeepConnected ??= { until: 0, busy: false });

async function touch(): Promise<void> {
  // 上一次还没回来，多半是数据库连不上，不再叠加
  if (state.busy) return;
  state.busy = true;
  await Promise.all(Array.from({ length: CONNECTIONS }, () => db.queryOne('SELECT 1 AS ok').catch(() => null)));
  state.busy = false;
}

/**
 * 收到消息时调用：先把几条连接连好，聊天期间一直连着，后面的读写就不用各等一次重连。
 * 没人聊天时不占用数据库。只在常驻进程里、数据库在远端时有用。
 */
export function keepDbConnected(): void {
  if (process.env.LONG_RUNNING !== '1' || getDatabaseEngine() !== 'libsql' || resolvePrimarySqlConfig()?.isFile !== false) return;
  state.until = Date.now() + KEEP_FOR_MS;
  if (state.timer) return;
  void touch();
  state.timer = setInterval(() => {
    if (Date.now() < state.until) return void touch();
    clearInterval(state.timer);
    state.timer = undefined;
  }, EVERY_MS);
  state.timer.unref();
}
