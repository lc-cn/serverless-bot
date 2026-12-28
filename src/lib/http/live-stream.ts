import { canHoldSockets } from '@/lib/bots/gateway-socket';

/** 隔这么久发一个空行：中间的代理不会当成断了，页面也能看出连接还在 */
const BEAT_MS = 20_000;
/** 到时间就断开让页面重新连：重新检查一次权限 */
const MAX_AGE_MS = 5 * 60_000;
/** 每条连接都占内存，再多的就让页面隔几秒来取一次 */
const MAX_OPEN = { visitor: 200, console: 100 };

/** 重启时先断开这些连接，不然进程要等它们自己断才退出 */
const stopping = ((globalThis as { __liveStopping?: AbortController }).__liveStopping ??= (() => {
  const abort = new AbortController();
  if (canHoldSockets()) process.once('SIGTERM', () => abort.abort());
  return abort;
})());

const open = ((globalThis as { __liveStreams?: Map<string, number> }).__liveStreams ??= new Map<string, number>());
const add = (key: string, n: number) => {
  const left = (open.get(key) ?? 0) + n;
  if (left > 0) open.set(key, left);
  else open.delete(key);
};

/**
 * 一直开着的响应，有变化时写一行。subscribe 收到的函数用来写，返回取消的办法。
 * limits：同一个人、同一个网络地址最多开几条。开不了时返回 204，页面改为隔几秒来取一次
 */
export function liveStream(
  request: Request,
  kind: keyof typeof MAX_OPEN,
  limits: { key: string | null; max: number }[],
  subscribe: (tell: (data: string) => void) => () => void,
): Response {
  const counted = [{ key: kind, max: MAX_OPEN[kind] }, ...limits.flatMap(({ key, max }) => (key ? [{ key: `${kind}:${key}`, max }] : []))];
  if (!canHoldSockets() || request.signal.aborted || counted.some(({ key, max }) => (open.get(key) ?? 0) >= max)) return new Response(null, { status: 204 });

  if (stopping.signal.aborted) return new Response(null, { status: 503, headers: { Connection: 'close' } });
  const text = new TextEncoder();
  let close = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let ended = false;
      const write = (line: string) => {
        if (ended) return;
        // 对方很久没有收，多半已经断了；不能一直攒着
        if ((controller.desiredSize ?? 0) < -1_000) return close();
        controller.enqueue(text.encode(line));
      };
      for (const { key } of counted) add(key, 1);
      const unsubscribe = subscribe((data) => write(`data: ${data}\n\n`));
      const beat = setInterval(() => write(':\n\n'), BEAT_MS);
      // 错开一点，免得重启以后总是一起重连
      const age = setTimeout(() => close(), MAX_AGE_MS * (0.8 + Math.random() * 0.4));
      close = () => {
        if (ended) return;
        ended = true;
        clearInterval(beat);
        clearTimeout(age);
        unsubscribe();
        stopping.signal.removeEventListener('abort', close);
        for (const { key } of counted) add(key, -1);
        try {
          controller.close();
        } catch {
          // 对方已经断开
        }
      };
      request.signal.addEventListener('abort', close, { once: true });
      stopping.signal.addEventListener('abort', close, { once: true });
      write(':\n\n');
    },
    cancel: () => close(),
  });
  return new Response(body, {
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' },
  });
}
