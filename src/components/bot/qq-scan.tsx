'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ExternalLink, Loader2, RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ErrorAlert } from '@/components/ui/page';
import { errorText } from '@/lib/http/api-wire-error';

const POLL_MS = 2_000;

type Reply = { state: 'starting' | 'over' | 'failed' } | { state: 'waiting'; url: string; image: string } | { state: 'done'; botId: string };

/** 用手机 QQ 扫码接入，不用复制 AppID 和 AppSecret */
export function QQScan({ onDone }: { onDone: (botId: string) => void }) {
  const t = useTranslations('AddBot.scan');
  const [round, setRound] = useState(0);
  const [code, setCode] = useState<{ url: string; image: string } | null>(null);
  /** 空字符串表示二维码过期 */
  const [ended, setEnded] = useState<string | null>(null);

  useEffect(() => {
    let left = false;
    let timer: ReturnType<typeof setTimeout>;
    /** 下一次要问的；从 QQ 回到页面时马上问 */
    let next: (() => void) | null = null;
    const later = (run: () => void, ms: number) => {
      next = () => {
        clearTimeout(timer);
        next = null;
        run();
      };
      timer = setTimeout(() => next?.(), ms);
    };
    const back = () => !document.hidden && next?.();
    document.addEventListener('visibilitychange', back);
    const call = async <T,>(url: string, method: string): Promise<T> => {
      const res = await fetch(url, { method });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(errorText(data, t('failed')));
      return data as T;
    };
    const ask = async (id: string, misses = 0) => {
      let reply: Reply;
      try {
        reply = await call<Reply>(`/api/qq-scan?id=${id}`, 'PUT');
      } catch (e) {
        if (left) return;
        // 网络断了一下再问；TypeError 是 fetch 没连上
        if (e instanceof TypeError && misses < 5) later(() => void ask(id, misses + 1), POLL_MS);
        else setEnded(e instanceof TypeError ? t('failed') : (e as Error).message);
        return;
      }
      if (left) return;
      if (reply.state === 'done') return onDone(reply.botId);
      if (reply.state === 'over') return setEnded('');
      if (reply.state === 'failed') return setEnded(t('failed'));
      if (reply.state === 'waiting') {
        const { url, image } = reply;
        setCode((c) => (c?.url === url ? c : { url, image }));
      }
      later(() => void ask(id), reply.state === 'starting' ? 500 : POLL_MS);
    };
    // 开发模式会连着挂载两次，晚一点再开始就只请求一次
    timer = setTimeout(() => {
      call<{ id: string }>('/api/qq-scan', 'POST').then(
        ({ id }) => left || void ask(id),
        (e) => left || setEnded(e instanceof TypeError ? t('failed') : e.message),
      );
    }, 50);
    return () => {
      left = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', back);
    };
    // onDone 每次渲染都是新的，不因此重新开始
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [round]);

  const again = () => {
    setCode(null);
    setEnded(null);
    setRound((n) => n + 1);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col items-center gap-5 sm:flex-row sm:items-start">
        {/* 深色模式下二维码也要白底才扫得出来 */}
        <div className="flex size-52 shrink-0 items-center justify-center rounded-xl border border-border bg-white p-2 text-neutral-600">
          {ended !== null ? (
            <Button type="button" variant="outline" size="sm" className="border-neutral-300 bg-white text-neutral-800 hover:bg-neutral-100 hover:text-neutral-900" onClick={again}>
              <RotateCw aria-hidden />
              {t('again')}
            </Button>
          ) : code ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={code.image} alt={t('alt')} className="size-full" />
          ) : (
            <Loader2 className="size-6 animate-spin" aria-label={t('loading')} />
          )}
        </div>
        <div className="min-w-0 space-y-3 text-sm text-muted-foreground">
          <p>{t('how')}</p>
          <p>{t('after')}</p>
          <p className="sm:hidden">{t('phone')}</p>
          {code && ended === null ? (
            <Button asChild variant="outline" size="sm" className="sm:hidden">
              <a href={code.url} target="_blank" rel="noopener noreferrer">
                {t('open')}
                <ExternalLink aria-hidden />
              </a>
            </Button>
          ) : null}
          {ended === '' ? <p role="status">{t('over')}</p> : null}
        </div>
      </div>
      {ended ? <ErrorAlert error={ended} /> : null}
    </div>
  );
}
