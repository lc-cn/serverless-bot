'use client';

import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { PageCrumb } from '@/components/layout/page-crumb';
import { Button } from '@/components/ui/button';
import { Overlay } from '@/components/ui/overlay';
import { useRouter } from '@/i18n/navigation';
import { sendJson } from '@/lib/http/send-json';
import { cn } from '@/lib/shared/utils';
import { ChatPanel } from './chat-panel';
import { PlatformMark } from './platform-mark';

/** 别人请我一起接待的机器人：只有会话 */
export function SharedBot({ bot, paused, me }: { bot: { id: string; platform: string; name: string }; paused: boolean; me: string }) {
  const t = useTranslations('Team');
  const router = useRouter();
  const chatWith = useSearchParams().get('with');
  const [leaving, setLeaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const select = (key: string | null) => window.history.pushState(null, '', key ? `?${new URLSearchParams({ with: key })}` : window.location.pathname);
  const leave = async () => {
    setBusy(true);
    if (await sendJson(`/api/bots/${encodeURIComponent(bot.id)}/members/${encodeURIComponent(me)}`, 'DELETE', undefined, t('failed'))) {
      router.replace('/dashboard');
      router.refresh();
    } else setBusy(false);
  };
  return (
    <div className={cn('space-y-4 short:space-y-2', chatWith && 'max-pad:space-y-0')}>
      <PageCrumb label={bot.name} />
      <header className={cn('flex items-center gap-3', chatWith && 'max-pad:hidden')}>
        <PlatformMark platform={bot.platform} className="size-12" />
        <div className="min-w-0 flex-1">
          <h1 className="console-page-title truncate">{bot.name}</h1>
          <p className="console-page-description">{t('sharedHint')}</p>
        </div>
        <Button type="button" variant="ghost" size="sm" onClick={() => setLeaving(true)}>
          {t('leave')}
        </Button>
      </header>
      <ChatPanel platform={bot.platform} botId={bot.id} botPaused={paused} canSend shared selected={chatWith} onSelect={select} onThreads={() => undefined} />
      <Overlay isOpen={leaving} onClose={() => setLeaving(false)} title={t('leaveTitle', { name: bot.name })}>
        <div className="space-y-5">
          <p className="text-sm">{t('leaveHint')}</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={() => setLeaving(false)}>
              {t('stay')}
            </Button>
            <Button type="button" variant="destructive" disabled={busy} onClick={() => void leave()}>
              {t('leave')}
            </Button>
          </div>
        </div>
      </Overlay>
    </div>
  );
}
