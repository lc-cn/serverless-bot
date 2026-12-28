import { useCallback, useEffect, useRef, useState } from 'react';
import { listenLive } from '@/lib/http/listen-live';
import { toJpeg } from '@/lib/http/upload-image';
import { MAX_VISITOR_IMAGE_BYTES } from '@/lib/webchat/look';
import type { WebMessage } from '@/lib/webchat/messages';

export type Shown = WebMessage & { state?: 'sending' | 'failed'; imageId?: string };
export type Problem = 'busy' | 'closed' | 'failed' | 'image' | null;

/** 连着服务器时有消息会马上知道，只隔一会儿来取一次以防漏掉 */
const LIVE_MS = 15_000;
/** 没连上时，刚发出去、等着回答时勤快些；窗口关着或切到别的页面时慢下来 */
const FAST_MS = 1_500;
const OPEN_MS = 4_000;
const IDLE_MS = 20_000;
const WAIT_MS = 60_000;
/** 手机换网络时请求可能一直没有回音，不能挡住后面的 */
const LOAD_TIMEOUT_MS = 10_000;
/** 往前多取一点，几条几乎同时写入时不会漏 */
const OVERLAP_MS = 5_000;

const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    // 有的浏览器不让嵌在别的网站里的页面存东西，关掉页面就忘了
    return null;
  }
};
const write = (key: string, value: string | null) => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {}
};

/** 收发网页聊天的消息。active 为 false 时（预览）什么都不请求 */
export function useWebChat(botId: string, { active, open }: { active: boolean; open: boolean }) {
  const base = `/api/webchat/${encodeURIComponent(botId)}`;
  const tokenKey = `webchat:${botId}`;
  const seenKey = `webchat:${botId}:seen`;
  const token = useRef<string | null>(null);
  const creating = useRef<Promise<string | null> | null>(null);
  const [ready, setReady] = useState(!active);
  const [saved, setSaved] = useState<Shown[]>([]);
  const [pending, setPending] = useState<Shown[]>([]);
  const [typing, setTyping] = useState(false);
  const [problem, setProblem] = useState<Problem>(null);
  const [seen, setSeen] = useState(0);
  const last = useRef(0);
  const hurryUntil = useRef(0);
  const live = useRef(false);
  const [known, setKnown] = useState(false);
  const loading = useRef<Promise<void> | null>(null);
  const again = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const isOpen = useRef(open);
  isOpen.current = open;

  /** 晚到的“凭证无效”说的可能是上一张 */
  const forget = useCallback((bad: string | null) => {
    if (token.current !== bad) return;
    token.current = null;
    last.current = 0;
    setKnown(false);
    write(tokenKey, null);
    setSaved([]);
  }, [tokenKey]);

  const fetchNew = useCallback(async () => {
    const mine = token.current;
    if (!mine) return;
    const res = await fetch(`${base}/messages?since=${Math.max(0, last.current - OVERLAP_MS)}`, { headers: { Authorization: `Bearer ${mine}` }, cache: 'no-store', signal: AbortSignal.timeout(LOAD_TIMEOUT_MS) }).catch(() => null);
    if (res?.status === 401) return forget(mine);
    if (!res?.ok || token.current !== mine) return;
    const data = (await res.json().catch(() => null)) as { messages: WebMessage[]; typing: boolean } | null;
    if (!data) return;
    setTyping(data.typing);
    if (!data.messages.length) return;
    last.current = Math.max(last.current, ...data.messages.map((m) => m.at));
    setSaved((old) => {
      const fresh = data.messages.filter((m) => !old.some((x) => x.id === m.id));
      return fresh.length ? [...old, ...fresh].sort((a, b) => a.at - b.at) : old;
    });
    setPending((old) => (old.some((p) => data.messages.some((m) => m.id === p.id)) ? old.filter((p) => !data.messages.some((m) => m.id === p.id)) : old));
    if (data.messages.at(-1)!.by !== 'visitor' && !data.typing) hurryUntil.current = Math.min(hurryUntil.current, Date.now() + OPEN_MS);
  }, [base, forget]);

  /** 正在取的时候又有变化，取完再取一次 */
  const load = useCallback((): Promise<void> => {
    if (loading.current) {
      again.current = true;
      return loading.current;
    }
    loading.current = (async () => {
      do {
        again.current = false;
        await fetchNew();
      } while (again.current);
    })().finally(() => {
      loading.current = null;
    });
    return loading.current;
  }, [fetchNew]);

  const schedule = useCallback(
    function next() {
      clearTimeout(timer.current);
      const wait = document.hidden || !isOpen.current ? IDLE_MS : live.current ? LIVE_MS : Date.now() < hurryUntil.current ? FAST_MS : OPEN_MS;
      timer.current = setTimeout(async () => {
        await load();
        next();
      }, wait);
    },
    [load],
  );

  useEffect(() => {
    if (!active) return;
    token.current = read(tokenKey);
    setKnown(token.current !== null);
    setSeen(Number(read(seenKey)) || 0);
    let gone = false;
    void load().then(() => {
      if (gone) return;
      setReady(true);
      schedule();
    });
    const back = () => {
      if (document.hidden) return;
      void load();
      schedule();
    };
    document.addEventListener('visibilitychange', back);
    return () => {
      gone = true;
      clearTimeout(timer.current);
      document.removeEventListener('visibilitychange', back);
    };
  }, [active, load, schedule, tokenKey, seenKey]);

  useEffect(() => {
    if (!active || !open) return;
    void load();
    schedule();
  }, [active, open, load, schedule]);

  useEffect(() => {
    if (!active || !open || !known) return;
    let stop: (() => void) | null = null;
    const leave = () => {
      stop?.();
      stop = null;
      live.current = false;
    };
    const sync = () => {
      if (document.hidden) return leave();
      stop ??= listenLive(`${base}/live`, {
        headers: () => ({ Authorization: `Bearer ${token.current}` }),
        onChange: () => void load(),
        onLive: (now) => {
          live.current = now;
          schedule();
        },
      });
    };
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => {
      document.removeEventListener('visibilitychange', sync);
      leave();
    };
  }, [active, open, known, base, load, schedule]);

  const newest = saved.findLast((m) => m.by !== 'visitor')?.at ?? 0;
  useEffect(() => {
    if (!active || !open || document.hidden || newest <= seen) return;
    setSeen(newest);
    write(seenKey, String(newest));
  }, [active, open, newest, seen, seenKey]);

  const getToken = useCallback((): Promise<string | null> => {
    if (token.current) return Promise.resolve(token.current);
    creating.current ??= (async () => {
      const res = await fetch(`${base}/session`, { method: 'POST' }).catch(() => null);
      const data = await res?.json().catch(() => null);
      if (!res?.ok) {
        setProblem(res?.status === 429 ? 'busy' : res?.status === 404 ? 'closed' : 'failed');
        return null;
      }
      token.current = data.token as string;
      write(tokenKey, token.current);
      setKnown(true);
      return token.current;
    })().finally(() => {
      creating.current = null;
    });
    return creating.current;
  }, [base, tokenKey]);

  const deliver = useCallback(
    async (message: Shown, again = true): Promise<void> => {
      setProblem(null);
      setPending((old) => [...old.filter((p) => p.id !== message.id), { ...message, state: 'sending' }]);
      const mine = await getToken();
      const res = mine
        ? await fetch(`${base}/messages`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${mine}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: message.id, text: message.text, image: message.imageId }),
          }).catch(() => null)
        : null;
      if (res?.status === 401 && again) {
        forget(mine);
        return deliver(message, false);
      }
      if (mine && !res?.ok) setProblem(res?.status === 429 ? 'busy' : res?.status === 404 ? 'closed' : 'failed');
      setPending((old) => old.map((p) => (p.id === message.id ? { ...p, state: res?.ok ? undefined : 'failed' } : p)));
      if (!res?.ok) return;
      hurryUntil.current = Date.now() + WAIT_MS;
      schedule();
    },
    [base, forget, getToken, schedule],
  );

  const say = useCallback((text: string) => void deliver({ id: crypto.randomUUID(), by: 'visitor', text, at: Date.now() }), [deliver]);

  const sendImage = useCallback(
    async (file: File): Promise<void> => {
      setProblem(null);
      const jpeg = await toJpeg(file, MAX_VISITOR_IMAGE_BYTES);
      if (!jpeg) return setProblem('image');
      const upload = async (again: boolean): Promise<Response | null> => {
        const mine = await getToken();
        if (!mine) return null;
        const res = await fetch(`${base}/images`, { method: 'POST', headers: { Authorization: `Bearer ${mine}`, 'Content-Type': 'image/jpeg' }, body: jpeg }).catch(() => null);
        if (res?.status !== 401 || !again) return res;
        forget(mine);
        return upload(false);
      };
      const res = await upload(true);
      const data = await res?.json().catch(() => null);
      // 没有回应：网络不好，或者取凭证时已经说过原因
      if (!res) return setProblem((old) => old ?? 'failed');
      if (!res.ok) return setProblem(res.status === 429 ? 'busy' : 'image');
      await deliver({ id: crypto.randomUUID(), by: 'visitor', text: '', at: Date.now(), images: [data.url], imageId: data.id });
    },
    [base, deliver, forget, getToken],
  );

  return {
    ready,
    messages: [...saved, ...pending],
    typing,
    problem,
    unread: saved.filter((m) => m.by !== 'visitor' && m.at > seen).length,
    say,
    sendImage,
    retry: (message: Shown) => void deliver(message),
  };
}
