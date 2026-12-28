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
const TIMEOUT_MS = 60_000;

type Undici = { fetch: typeof import('undici').fetch; dispatcher: import('undici').Agent };
/** 整个进程共用一份，重新建立数据库客户端时连接数上限仍然有效 */
let ready: Promise<Undici> | undefined;

/** 给 @libsql/client 用的 fetch。undici 按需加载，Workers 用不了 */
export function keepConnectedFetch(): (request: Request) => Promise<Response> {
  return async (request) => {
    ready ??= import('undici').then(({ Agent, fetch }) => ({
      fetch,
      dispatcher: new Agent({ keepAliveTimeout: KEEP_MS, connections: MAX_CONNECTIONS, headersTimeout: TIMEOUT_MS, bodyTimeout: TIMEOUT_MS }),
    }));
    const { fetch, dispatcher } = await ready;
    // 自带的 Request 和 undici 包里的不是同一个，要拆开传；内容都是 JSON
    const body = request.body ? await request.text() : undefined;
    return (await fetch(request.url, { method: request.method, headers: [...request.headers], body, dispatcher })) as unknown as Response;
  };
}
