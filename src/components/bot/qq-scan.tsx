'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ExternalLink, Loader2, RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ErrorAlert } from '@/components/ui/page';
import { useScan } from './use-scan';

const POLL_MS = 2_000;

type Reply = { state: 'starting' | 'over' | 'failed' } | { state: 'waiting'; url: string; image: string } | { state: 'done'; botId: string };

/** 用手机 QQ 扫码接入，不用复制 AppID 和 AppSecret */
export function QQScan({ onDone }: { onDone: (botId: string) => void }) {
  const t = useTranslations('AddBot.scan');
  const [round, setRound] = useState(0);
  const [code, setCode] = useState<{ url: string; image: string } | null>(null);
  /** 空字符串表示二维码过期 */
  const [ended, setEnded] = useState<string | null>(null);

  useScan<Reply>({
    round,
    url: '/api/qq-scan',
    failed: t('failed'),
    onFail: setEnded,
    onReply: (reply) => {
      if (reply.state === 'done') onDone(reply.botId);
      else if (reply.state === 'over') setEnded('');
      else if (reply.state === 'failed') setEnded(t('failed'));
      else if (reply.state === 'starting') return 500;
      else if (reply.state === 'waiting') {
        const { url, image } = reply;
        setCode((c) => (c?.url === url ? c : { url, image }));
        return POLL_MS;
      }
      return null;
    },
  });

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
