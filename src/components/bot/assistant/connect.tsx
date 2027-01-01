'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ExternalLink, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { CopyButton } from '@/components/ui/copy-button';
import type { PublicBot } from '@/lib/bots/bot-secrets';
import { sendJson } from '@/lib/http/send-json';
import { usePlatformText } from '../platform-text';

export type Pending = { expiresAt: number; peer: { id: string; name: string } | null };

/** 让网站认得他的聊天账号：发一个码过去，再由他确认是自己 */
export function Connect({ url, bot, username, link, stale, canEdit, onChanged, onDone, onCancel }: {
  url: string;
  bot: PublicBot;
  username?: string;
  link: Pending | null;
  /** 机器人换成了别的账号 */
  stale: boolean;
  canEdit: boolean;
  onChanged: () => Promise<void>;
  onDone: () => void;
  onCancel?: () => void;
}) {
  const t = useTranslations('Assistant.connect');
  const platformName = usePlatformText().name(bot.platform, bot.platform);
  /** 只有刚要来的时候知道，刷新页面后要重新要一个 */
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    await work();
    await onChanged();
    setBusy(false);
  };
  const start = () => run(async () => setCode((await sendJson<{ code: string }>(`${url}/link`, 'POST', {}, t('failed')))?.code ?? ''));
  const cancel = () =>
    run(async () => {
      if (link) await sendJson(`${url}/link`, 'DELETE', undefined, t('failed'));
      setCode('');
      onCancel?.();
    });
  const peer = link?.peer;
  const confirm = () =>
    run(async () => {
      if (await sendJson(`${url}/link/confirm`, 'POST', { peerId: peer!.id, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }, t('failed'))) onDone();
    });

  if (peer) {
    return (
      <Card className="max-w-2xl gap-4 p-5">
        <div>
          <h2 className="text-base font-semibold">{peer.name ? t('isItYou', { name: peer.name }) : t('isItYouNoName', { platform: platformName })}</h2>
          <p className="text-sm text-muted-foreground">{t('isItYouHint')}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={busy || !canEdit} onClick={() => void confirm()}>
            {t('yes')}
          </Button>
          <Button type="button" variant="outline" disabled={busy || !canEdit} onClick={() => void cancel()}>
            {t('no')}
          </Button>
        </div>
      </Card>
    );
  }
  const waiting = Boolean(link && code);
  const isTelegram = bot.platform === 'telegram';
  const typed = isTelegram ? `/start ${code}` : code;
  return (
    <Card className="max-w-2xl gap-4 p-5">
      <div>
        <h2 className="text-base font-semibold">{t(stale ? 'staleTitle' : 'title')}</h2>
        <p className="text-sm text-muted-foreground">{t(stale ? 'staleHint' : 'hint')}</p>
      </div>
      {waiting ? (
        <>
          {isTelegram && username ? (
            <Button asChild className="w-fit max-sm:w-full">
              <a href={`https://t.me/${username}?start=${code}`} target="_blank" rel="noopener noreferrer">
                {t('open')}
                <ExternalLink aria-hidden />
              </a>
            </Button>
          ) : (
            <div className="space-y-2">
              <p className="text-sm">{t('send', { platform: platformName, name: bot.name })}</p>
              <div className="flex items-center gap-2">
                <code className={isTelegram ? 'min-w-0 break-all rounded-lg bg-muted px-3 py-2 text-sm' : 'rounded-lg bg-muted px-4 py-2 text-2xl font-semibold tracking-widest tabular-nums'}>{typed}</code>
                <CopyButton text={typed} />
              </div>
            </div>
          )}
          <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
            {t(isTelegram && username ? 'waitingStart' : 'waiting')}
          </p>
        </>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {waiting ? null : (
          <Button type="button" disabled={busy || !canEdit} onClick={() => void start()}>
            {t(link ? 'again' : 'start')}
          </Button>
        )}
        {waiting || onCancel ? (
          <Button type="button" variant="outline" disabled={busy} onClick={() => void cancel()}>
            {t('cancel')}
          </Button>
        ) : null}
      </div>
    </Card>
  );
}
