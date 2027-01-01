const TIMEOUT_MS = 30_000;
/** 平台要求等得更久时不再等，按失败处理 */
const MAX_WAIT_MS = 15_000;
const MAX_TRIES = 3;

/** 连都没连上，平台一定没收到。说清楚，免得被当成“可能已经送到” */
const NOT_CONNECTED = /^(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|UND_ERR_CONNECT_TIMEOUT)$/;
function explain(error: unknown): unknown {
  for (let e = error, depth = 0; e instanceof Error && depth < 5; e = e.cause, depth++) {
    const code = String((e as { code?: unknown }).code ?? '');
    if (NOT_CONNECTED.test(code)) return new Error(`连不上平台 (${code === 'UND_ERR_CONNECT_TIMEOUT' ? 'connect' : code})`, { cause: error });
  }
  return error;
}

/** 平台要求等多久，单位毫秒。Telegram 和 Discord 写在内容里，其他写在响应头里 */
async function askedToWait(response: Response): Promise<number> {
  const body = (await response
    .clone()
    .json()
    .catch(() => null)) as { retry_after?: unknown; parameters?: { retry_after?: unknown } } | null;
  const seconds = Number(body?.parameters?.retry_after ?? body?.retry_after ?? response.headers.get('retry-after') ?? 1);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : 1000;
}

/**
 * 请求聊天平台的接口：限制时长；平台说发得太快（429）时按要求等一会儿再发。
 * 429 说明平台没有处理这次请求，重发不会重复。超时和其他错误不重发，因为消息可能已经发出去了。
 */
export async function platformFetch(
  url: string,
  init: RequestInit = {},
  send: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<Response> {
  for (let tries = 1; ; tries++) {
    const response = await send(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) }).catch((error) => {
      throw explain(error);
    });
    if (response.status !== 429 || tries === MAX_TRIES) return response;
    const wait = await askedToWait(response);
    if (wait > MAX_WAIT_MS) return response;
    await response.body?.cancel();
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}
