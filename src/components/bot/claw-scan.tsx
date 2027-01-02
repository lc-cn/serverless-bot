'use client';

import { useRef, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2, RotateCw, Smartphone } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ErrorAlert } from '@/components/ui/page';
import { useScan } from './use-scan';

const POLL_MS = 2_000;

type Ended = 'over' | 'failed' | 'bound' | 'pinBlocked';
type Reply = { state: 'starting' | Ended } | { state: 'waiting'; image: string; seen: boolean; pin: 'ask' | 'wrong' | null } | { state: 'done'; botId: string };

/** 用手机微信扫码，把自己微信里的 ClawBot 接过来 */
export function ClawScan({ onDone }: { onDone: (botId: string) => void }) {
  const t = useTranslations('AddBot.claw');
  const [round, setRound] = useState(0);
  const [now, setNow] = useState<Extract<Reply, { state: 'waiting' }> | null>(null);
  const [ended, setEnded] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  /** 填好了，等下一次问的时候带过去 */
  const code = useRef('');
  const askNow = useScan<Reply>({
    round,
    url: '/api/claw-scan',
    body: () => {
      const sent = code.current;
      code.current = '';
      return { ...(sent ? { code: sent } : {}), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone };
    },
    failed: t('failed'),
    onFail: setEnded,
    onReply: (reply) => {
      if (reply.state === 'done') onDone(reply.botId);
      else if (reply.state === 'starting') return 500;
      else if (reply.state !== 'waiting') setEnded(t(reply.state));
      else {
        setNow(reply);
        return POLL_MS;
      }
      return null;
    },
  });

  const again = () => {
    setNow(null);
    setEnded(null);
    setTyped('');
    setRound((n) => n + 1);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    code.current = typed.trim();
    setTyped('');
    setNow((x) => x && { ...x, pin: null });
    askNow();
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
          ) : now?.seen || now?.pin ? (
            <Smartphone className="size-10" aria-hidden />
          ) : now ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={now.image} alt={t('alt')} className="size-full" />
          ) : (
            <Loader2 className="size-6 animate-spin" aria-label={t('loading')} />
          )}
        </div>
        <div className="min-w-0 space-y-3 text-sm text-muted-foreground">
          {ended === null && now?.pin ? (
            <form onSubmit={submit} className="space-y-2">
              <Label htmlFor="claw-pin" className="text-foreground">
                {t(now.pin === 'wrong' ? 'pinWrong' : 'pin')}
              </Label>
              <div className="flex gap-2">
                <Input id="claw-pin" inputMode="numeric" autoComplete="off" autoFocus required pattern="\s*\d{1,12}\s*" className="w-36" value={typed} onChange={(e) => setTyped(e.target.value)} />
                <Button type="submit">{t('pinSubmit')}</Button>
              </div>
            </form>
          ) : ended === null && now?.seen ? (
            <p role="status" className="text-foreground">
              {t('seen')}
            </p>
          ) : (
            <>
              <p>{t('how')}</p>
              <p className="sm:hidden">{t('phone')}</p>
            </>
          )}
          <p>{t('limits')}</p>
        </div>
      </div>
      {ended ? <ErrorAlert error={ended} /> : null}
    </div>
  );
}
