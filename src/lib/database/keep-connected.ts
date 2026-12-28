/**
 * 运行时自带的 fetch 空闲 4 秒就断开，隔一阵才来的消息要先花两三次往返重新连接。
 * 这里多保留一会儿，配合每隔 PING_MS 问一次（src/lib/runtime/stay-ready.ts），常用的几条就一直连着。
 */
export const PING_MS = 20_000;
/** 一条消息同时读写的大约就这么多 */
export const WARM_CONNECTIONS = 6;
const KEEP_MS = PING_MS + 5_000;
const MAX_CONNECTIONS = 12;
/** 连接坏了却没有断开时，不能让后面的消息一直等 */
const TIMEOUT_MS = 30_000;

/** 给 @libsql/client 用的 fetch。undici 按需加载，Workers 用不了 */
export function keepConnectedFetch(): (request: Request) => Promise<Response> {
  const ready = import('undici').then(({ Agent, fetch }) => ({
    fetch,
    dispatcher: new Agent({ keepAliveTimeout: KEEP_MS, connections: MAX_CONNECTIONS, headersTimeout: TIMEOUT_MS, bodyTimeout: TIMEOUT_MS }),
  }));
  return async (request) => {
    const { fetch, dispatcher } = await ready;
    // 自带的 Request 和 undici 包里的不是同一个，要拆开传
    const body = request.body ? await request.arrayBuffer() : undefined;
    const response = await fetch(request.url, { method: request.method, headers: [...request.headers], body, dispatcher });
    return response as unknown as Response;
  };
}
