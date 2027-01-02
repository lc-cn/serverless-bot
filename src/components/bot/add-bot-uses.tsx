'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { AlarmClock, BellRing, Loader2, MessageSquareText, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page';
import type { BotUse } from '@/lib/bots/bot-settings';
import { canPush } from '@/lib/bots/platform-abilities';
import { canManageGroups } from '@/lib/groups/cards';
import { cn } from '@/lib/shared/utils';
import { sendJson } from '@/lib/http/send-json';

const CHOICES = [
  { use: 'answer', icon: MessageSquareText },
  { use: 'groups', icon: Users },
  { use: 'notices', icon: BellRing },
  { use: 'self', icon: AlarmClock },
] as const satisfies { use: BotUse; icon: unknown }[];

/** 这个平台做得到的。只剩回答一种时不用问 */
export const usesFor = (platform: string): BotUse[] => platform === 'wechat_claw' ? ['self'] : ['answer', ...(canManageGroups(platform) ? (['groups'] as const) : []), ...(canPush(platform) ? (['notices', 'self'] as const) : [])];

/** 接好以后问一句拿来做什么，只决定先显示什么 */
export function AskUses({ botId, platform, onDone }: { botId: string; platform: string; /** 跳过时是空的 */ onDone: (uses: BotUse[]) => void }) {
  const t = useTranslations('AddBot.uses');
  const [uses, setUses] = useState<BotUse[]>([]);
  const [busy, setBusy] = useState(false);
  const choices = CHOICES.filter(({ use }) => usesFor(platform).includes(use));
  const next = async () => {
    setBusy(true);
    if (await sendJson(`/api/bots/${encodeURIComponent(botId)}/uses`, 'PUT', { uses }, t('failed'))) return onDone(uses);
    setBusy(false);
  };
  return (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <PageHeader title={t('title')} description={t('hint')} />
      <Card className="gap-5 p-5">
        <div className={cn('grid gap-3', choices.length % 2 === 0 && 'sm:grid-cols-2')} role="group" aria-label={t('title')}>
          {choices.map(({ use, icon: Icon }) => (
            <label
              key={use}
              className="flex cursor-pointer items-start gap-3 rounded-xl border border-border p-4 transition-colors hover:border-primary-line has-checked:border-primary-line has-checked:bg-primary-soft has-focus-visible:outline-2 has-focus-visible:outline-ring"
            >
              <Icon className="mt-0.5 size-5 shrink-0 text-brand" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">{t(`${use}.title`)}</span>
                <span className="block text-[13px] text-muted-foreground">{t(use === 'groups' && platform === 'qq' ? 'groups.hintQQ' : `${use}.hint`)}</span>
              </span>
              <input
                type="checkbox"
                className="mt-0.5 size-4 shrink-0 accent-primary"
                checked={uses.includes(use)}
                disabled={busy}
                onChange={(e) => setUses(e.target.checked ? [...uses, use] : uses.filter((x) => x !== use))}
              />
            </label>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="lg" className="max-sm:w-full" disabled={busy || !uses.length} onClick={() => void next()}>
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {t('next')}
          </Button>
          <Button type="button" size="lg" variant="ghost" className="max-sm:w-full" disabled={busy} onClick={() => onDone([])}>
            {t('skip')}
          </Button>
        </div>
      </Card>
    </div>
  );
}
