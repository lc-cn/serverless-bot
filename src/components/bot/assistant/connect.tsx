'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ExternalLink, Loader2 } from 'lucide-react';
import { Link } from '@/i18n/navigation';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { CopyButton } from '@/components/ui/copy-button';
import type { PublicBot } from '@/lib/bots/bot-secrets';
import { sendJson } from '@/lib/http/send-json';
import { qrImage } from '@/lib/shared/qr-image';
import { Terms, type WhichAi } from './terms';
import { planTry } from './try-it';

export type Pending = { expiresAt: number; peer: { id: string; name: string } | null };

/** 码只在要来的那一次给出。手机上去聊天软件再回来，页面可能重新打开过，所以在这个浏览器标签里记着 */
type Kept = { code: string; expiresAt: number };
const keyOf = (botId: string) => `assistant-link:${botId}`;
const readKept = (botId: string): Kept | null => {
  try {
    return JSON.parse(sessionStorage.getItem(keyOf(botId)) ?? 'null');
  } catch {
    return null;
  }
};
const keep = (botId: string, kept: Kept | null) => {
  try {
    if (kept) sessionStorage.setItem(keyOf(botId), JSON.stringify(kept));
    else sessionStorage.removeItem(keyOf(botId));
  } catch {
    // 不能存时，页面重新打开后要再要一个
  }
};

/** 让网站认得他的聊天账号：发一个码过去，再由他确认是自己 */
export function Connect({ url, bot, platformName, username, link, stale, agreed, ai, canEdit, onChanged, onDone, onCancel }: {
  url: string;
  bot: PublicBot;
  platformName: string;
  username?: string;
  link: Pending | null;
  /** 机器人换成了别的账号 */
  stale: boolean;
  /** 以前同意过，换账号不用再问 */
  agreed: boolean;
  ai: WhichAi;
  canEdit: boolean;
  onChanged: () => Promise<void>;
  onDone: () => void;
  onCancel?: () => void;
}) {
  const t = useTranslations('Assistant.connect');
  const [kept, setKept] = useState(() => readKept(bot.id));
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    await work();
    await onChanged();
    setBusy(false);
  };
  const remember = (next: Kept | null) => {
    keep(bot.id, next);
    setKept(next);
  };
  const start = () => run(async () => remember(await sendJson<Kept>(`${url}/link`, 'POST', {}, t('failed'))));
  // 打开就把码准备好。另一个窗口正在连时不换，那边的码会失效
  const begun = useRef(false);
  useEffect(() => {
    if (begun.current || link || !canEdit) return;
    begun.current = true;
    void start();
  });
  const cancel = (done?: () => void) =>
    run(async () => {
      begun.current = true;
      if (link) await sendJson(`${url}/link`, 'DELETE', undefined, t('failed'));
      remember(null);
      done?.();
    });
  const peer = link?.peer;
  const confirm = () =>
    run(async () => {
      if (!(await sendJson(`${url}/link/confirm`, 'POST', { peerId: peer!.id, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }, t('failed')))) return;
      // 条款就写在按钮上面。这一步没成功时，页面会单独再问一次
      if (!agreed) await sendJson(url, 'PATCH', { agree: true }, t('failed'));
      keep(bot.id, null);
      planTry(bot.id);
      onDone();
    });

  if (peer) {
    return (
      <Card className="max-w-2xl gap-4 p-5">
        <div>
          <h2 className="text-base font-semibold">{peer.name ? t('isItYou', { name: peer.name }) : t('isItYouNoName', { platform: platformName })}</h2>
          <p className="text-sm text-muted-foreground">{t('isItYouHint')}</p>
        </div>
        {agreed ? null : <Terms ai={ai} platform={bot.platform} platformName={platformName} />}
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={busy || !canEdit} onClick={() => void confirm()}>
            {t(agreed ? 'yes' : 'yesAgree')}
          </Button>
          <Button type="button" variant="outline" disabled={busy || !canEdit} onClick={() => void cancel()}>
            {t('no')}
          </Button>
        </div>
      </Card>
    );
  }
  const code = link && kept?.expiresAt === link.expiresAt ? kept.code : null;
  const isTelegram = bot.platform === 'telegram';
  const typed = isTelegram ? `/start ${code}` : code;
  const chat = isTelegram && username && code ? `https://t.me/${username}?start=${code}` : null;
  return (
    <Card className="max-w-2xl gap-4 p-5">
      <div>
        <h2 className="text-base font-semibold">{t(stale ? 'staleTitle' : onCancel ? 'moveTitle' : 'title')}</h2>
        <p className="text-sm text-muted-foreground">{t(stale ? 'staleHint' : onCancel ? 'moveHint' : 'hint')}</p>
      </div>
      {code ? (
        <>
          {chat ? (
            <div className="flex flex-wrap items-center gap-5">
              {/* 电脑上没装 Telegram 的，用手机扫 */}
              <div className="size-40 shrink-0 rounded-xl border border-border bg-white p-2 max-sm:hidden">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={qrImage(chat)} alt={t('alt')} className="size-full" />
              </div>
              <div className="min-w-0 flex-1 basis-56 space-y-3">
                <p className="text-sm max-sm:hidden">{t('scan')}</p>
                <Button asChild className="w-fit max-sm:w-full">
                  <a href={chat} target="_blank" rel="noopener noreferrer">
                    {t('open')}
                    <ExternalLink aria-hidden />
                  </a>
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <p className="text-sm">{t('send', { platform: platformName, name: bot.name })}</p>
              <div className="flex items-center gap-2">
                <code className={isTelegram ? 'min-w-0 break-all rounded-lg bg-muted px-3 py-2 text-sm' : 'rounded-lg bg-muted px-4 py-2 text-2xl font-semibold tracking-widest tabular-nums'}>{typed}</code>
                <CopyButton text={typed!} />
              </div>
              {bot.platform === 'qq' || bot.platform === 'line' ? <p className="text-sm text-muted-foreground">{t('friend')}</p> : null}
              {bot.platform === 'discord' && !bot.live ? (
                <p className="text-sm text-warning">
                  {t.rich('discord', {
                    link: (chunks) => (
                      <Link href={`/adapter/discord/${bot.id}?tab=settings`} className="font-medium underline underline-offset-4">
                        {chunks}
                      </Link>
                    ),
                  })}
                </p>
              ) : null}
            </div>
          )}
          <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
            {t(chat ? 'waitingStart' : 'waiting')}
          </p>
        </>
      ) : busy ? null : link ? (
        <p className="text-sm text-muted-foreground">{t('elsewhere')}</p>
      ) : kept ? (
        <p className="text-sm text-muted-foreground">{t('expired')}</p>
      ) : null}
      {code && !onCancel ? null : (
        <div className="flex flex-wrap gap-2">
          {code ? null : (
            <Button type="button" disabled={busy || !canEdit} onClick={() => void start()}>
              {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
              {t('start')}
            </Button>
          )}
          {onCancel ? (
            <Button type="button" variant="outline" disabled={busy} onClick={() => void cancel(onCancel)}>
              {t('cancel')}
            </Button>
          ) : null}
        </div>
      )}
    </Card>
  );
}
