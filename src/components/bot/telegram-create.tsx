'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { ExternalLink, Loader2, RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ErrorAlert } from '@/components/ui/page';
import { errorText } from '@/lib/http/api-wire-error';

const POLL_MS = 2_000;
const URL_PATH = '/api/telegram-managed';

type State = { state: 'waiting' | 'opened' | 'over' } | { state: 'made'; username: string } | { state: 'done'; botId: string };

/** 在 Telegram 里点几下就建好机器人，回来填一个确认码，不用复制 Token */
export function TelegramCreate({ onDone }: { onDone: (botId: string) => void }) {
  const t = useTranslations('AddBot.create');
  const [round, setRound] = useState(0);
  const [link, setLink] = useState<{ url: string; image: string } | null>(null);
  const [now, setNow] = useState<State>({ state: 'waiting' });
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  /** 开始不了的原因 */
  const [blocked, setBlocked] = useState('');
  const [error, setError] = useState('');
  const finished = useRef(false);

  const finish = (botId: string) => {
    if (finished.current) return;
    finished.current = true;
    onDone(botId);
  };

  useEffect(() => {
    let left = false;
    let timer: ReturnType<typeof setTimeout>;
    let started = false;
    const ask = async () => {
      clearTimeout(timer);
      const res = await fetch(URL_PATH).catch(() => null);
      const reply = res?.ok ? ((await res.json().catch(() => null)) as State | null) : null;
      if (left) return;
      if (reply) setNow(reply);
      if (reply?.state === 'done') return finish(reply.botId);
      if (reply?.state === 'over') return;
      // 断网时也接着问
      clearTimeout(timer);
      timer = setTimeout(() => void ask(), POLL_MS);
    };
    // 从 Telegram 回到页面时马上问
    const back = () => !document.hidden && started && void ask();
    document.addEventListener('visibilitychange', back);
    // 开发模式会连着挂载两次，晚一点再开始就只请求一次
    timer = setTimeout(async () => {
      const res = await fetch(URL_PATH, { method: 'POST' }).catch(() => null);
      const data = await res?.json().catch(() => null);
      if (left) return;
      if (!res?.ok || !data?.url) return setBlocked(errorText(data, t('failed')));
      setLink(data);
      started = true;
      void ask();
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
    setLink(null);
    setNow({ state: 'waiting' });
    setPin('');
    setBlocked('');
    setError('');
    setRound((n) => n + 1);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    const res = await fetch(URL_PATH, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin }) }).catch(() => null);
    const data = await res?.json().catch(() => null);
    if (res?.ok && data?.botId) return finish(data.botId);
    setError(errorText(data, t('failed')));
    setBusy(false);
  };

  if (blocked || now.state === 'over') {
    return (
      <div className="space-y-4">
        {error || blocked ? <ErrorAlert error={error || blocked} /> : <p role="status" className="text-sm text-muted-foreground">{t('over')}</p>}
        <Button type="button" variant="outline" onClick={again}>
          <RotateCw aria-hidden />
          {t('again')}
        </Button>
      </div>
    );
  }

  if (now.state === 'made') {
    return (
      <form onSubmit={submit} className="max-w-sm space-y-4">
        <p role="status" className="text-sm text-muted-foreground">{t('made', { bot: now.username })}</p>
        <div className="space-y-2">
          <Label htmlFor="telegram-pin">{t('pin')}</Label>
          <Input
            id="telegram-pin"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\s*(\d\s*){6}"
            title={t('pinHint')}
            placeholder="000000"
            autoFocus
            required
            value={pin}
            onChange={(e) => setPin(e.target.value)}
          />
        </div>
        {error ? <ErrorAlert error={error} /> : null}
        <Button type="submit" size="lg" disabled={busy} className="max-sm:w-full">
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {t(busy ? 'connecting' : 'submit')}
        </Button>
      </form>
    );
  }

  return (
    <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
      {/* 手机上直接点按钮，不用扫；深色模式下二维码也要白底才扫得出来 */}
      <div className="hidden size-44 shrink-0 items-center justify-center rounded-xl border border-border bg-white p-2 text-neutral-600 sm:flex">
        {link ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={link.image} alt={t('alt')} className="size-full" />
        ) : (
          <Loader2 className="size-6 animate-spin" aria-label={t('loading')} />
        )}
      </div>
      <div className="min-w-0 space-y-4 text-sm text-muted-foreground">
        <ol className="list-decimal space-y-1 pl-5">
          <li>{t('step1')}</li>
          <li>{t('step2')}</li>
          <li>{t('step3')}</li>
        </ol>
        {link ? (
          <Button asChild size="lg" className="max-sm:w-full">
            <a href={link.url} target="_blank" rel="noopener noreferrer">
              {t('open')}
              <ExternalLink aria-hidden />
            </a>
          </Button>
        ) : (
          <Button size="lg" className="max-sm:w-full" disabled>
            {t('open')}
          </Button>
        )}
        <p className="max-sm:hidden">{t('scan')}</p>
        <p role="status" className="flex items-center gap-2">
          {now.state === 'opened' ? (
            <>
              <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
              {t('opened')}
            </>
          ) : null}
        </p>
        <p className="text-xs">{t('owner')}</p>
      </div>
    </div>
  );
}
