import { useEffect, useRef } from 'react';
import { errorText } from '@/lib/http/api-wire-error';

type Options<Reply> = {
  /** 变了就重新开始 */
  round: number;
  /** POST 开始，PUT ?id= 问进度 */
  url: string;
  /** 每次问时带上的内容 */
  body?: () => object;
  /** 返回多少毫秒后再问；null 是不用问了 */
  onReply: (reply: Reply) => number | null;
  onFail: (message: string) => void;
  failed: string;
};
const AGAIN_MS = 2_000;

/** 等手机扫码：开始一次，然后一直问到有结果。返回的函数用来马上再问一次 */
export function useScan<Reply>(options: Options<Reply>): () => void {
  const latest = useRef(options);
  latest.current = options;
  /** 下一次要问的 */
  const next = useRef<(() => void) | null>(null);

  useEffect(() => {
    let left = false;
    let timer: ReturnType<typeof setTimeout>;
    const { url } = latest.current;
    const later = (run: () => void, ms: number) => {
      next.current = () => {
        clearTimeout(timer);
        next.current = null;
        run();
      };
      timer = setTimeout(() => next.current?.(), ms);
    };
    // 从聊天软件回到页面时马上问
    const back = () => !document.hidden && next.current?.();
    document.addEventListener('visibilitychange', back);
    const call = async <T,>(path: string, method: string, body?: object): Promise<T> => {
      const res = await fetch(path, { method, body: body && JSON.stringify(body) });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(errorText(data, latest.current.failed));
      return data as T;
    };
    const ask = async (id: string, misses = 0) => {
      let reply: Reply;
      try {
        reply = await call<Reply>(`${url}?id=${id}`, 'PUT', latest.current.body?.());
      } catch (e) {
        if (left) return;
        // 网络断了一下再问；TypeError 是 fetch 没连上
        if (e instanceof TypeError && misses < 5) later(() => void ask(id, misses + 1), AGAIN_MS);
        else latest.current.onFail(e instanceof TypeError ? latest.current.failed : (e as Error).message);
        return;
      }
      if (left) return;
      const ms = latest.current.onReply(reply);
      if (ms !== null) later(() => void ask(id), ms);
    };
    // 开发模式会连着挂载两次，晚一点再开始就只请求一次
    timer = setTimeout(() => {
      call<{ id: string }>(url, 'POST').then(
        ({ id }) => left || void ask(id),
        (e) => left || latest.current.onFail(e instanceof TypeError ? latest.current.failed : e.message),
      );
    }, 50);
    return () => {
      left = true;
      next.current = null;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', back);
    };
  }, [options.round]);

  return () => next.current?.();
}
