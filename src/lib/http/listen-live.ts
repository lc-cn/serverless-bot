/** 多久没有动静就当成断了，重新连。服务器每 20 秒会发一个空行 */
const SILENT_MS = 45_000;
const RETRY_MS = [1_000, 3_000, 10_000, 30_000];
/** 服务器说开不了（人太多，或者这种部署不支持）时，过一会儿再问 */
const REFUSED_MS = 60_000;

/**
 * 连着服务器，有变化时调用 onChange；刚连上时也调用一次（没有 chat），补上断开期间的。
 * onLive 告诉页面现在连着没有：没连着时要自己勤快点来取。返回断开的办法。
 */
export function listenLive(url: string, { headers, onChange, onLive }: { headers?: () => HeadersInit; onChange: (chat?: string) => void; onLive: (live: boolean) => void }): () => void {
  const stopped = new AbortController();
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      stopped.signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
    });

  /** 返回过多久再连 */
  const connect = async (failures: number): Promise<{ wait: number; failures: number }> => {
    const abort = new AbortController();
    const stop = () => abort.abort();
    stopped.signal.addEventListener('abort', stop, { once: true });
    let timer = setTimeout(stop, SILENT_MS);
    const retry = { wait: RETRY_MS[Math.min(failures, RETRY_MS.length - 1)], failures: failures + 1 };
    let live = false;
    try {
      const res = await fetch(url, { headers: headers?.(), cache: 'no-store', signal: abort.signal });
      if (res.status !== 200 || !res.body) return res.status >= 500 ? retry : { wait: REFUSED_MS, failures: 0 };
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let rest = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return live ? { wait: 200 + Math.random() * 1_000, failures: 0 } : retry;
        clearTimeout(timer);
        timer = setTimeout(stop, SILENT_MS);
        if (!live) {
          live = true;
          onLive(true);
          onChange();
        }
        const lines = (rest + value).split('\n');
        rest = lines.pop()!;
        for (const chat of new Set(lines.filter((x) => x.startsWith('data: ')).map((x) => x.slice(6)))) onChange(chat);
      }
    } catch {
      return live ? { wait: RETRY_MS[0], failures: 0 } : retry;
    } finally {
      clearTimeout(timer);
      stopped.signal.removeEventListener('abort', stop);
      if (live && !stopped.signal.aborted) onLive(false);
    }
  };

  void (async () => {
    let failures = 0;
    while (!stopped.signal.aborted) {
      const next = await connect(failures);
      failures = next.failures;
      await sleep(next.wait);
    }
  })();
  return () => stopped.abort();
}
