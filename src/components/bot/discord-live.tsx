'use client';

import { useId } from 'react';
import { useTranslations } from 'next-intl';
import { CircleCheck, CircleX, Ear, ExternalLink, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import type { useBotConnection } from './bot-connection';
import { SettingsGroup } from './settings-group';

const PORTAL = 'https://discord.com/developers/applications';

/** Discord 平时只把命令和按钮交给机器人；打开后保持连接，频道里的普通消息、私信和进出服务器也收得到 */
export function DiscordLiveSwitch({ link, enabled, canEdit }: { link: ReturnType<typeof useBotConnection>; enabled: boolean; canEdit: boolean }) {
  const t = useTranslations('DiscordLive');
  const id = useId();
  const { connection, busy, load } = link;
  const live = connection?.live;
  if (!live || (!live.can && !live.on)) return null;
  const { on, state } = live;
  /** Discord 那边没开的权限，少了哪些功能 */
  const missing = on ? (['hears', 'members'] as const).filter((key) => !live[key]) : [];

  return (
    <SettingsGroup icon={Ear} title={t('title')} hint={t('hint')}>
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <Label htmlFor={id}>{t('label')}</Label>
          <p className="text-xs text-muted-foreground">{t('about')}</p>
        </div>
        <Switch id={id} checked={on} disabled={!canEdit || !enabled || busy} onCheckedChange={(next) => void load('PATCH', { live: next })} />
      </div>
      {busy || on ? (
        <p className="flex items-start gap-2 text-sm" role="status">
          {busy || state === 'connecting' ? (
            <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />
          ) : state === 'connected' ? (
            <CircleCheck className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
          ) : (
            <CircleX className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
          )}
          {t(busy ? 'busy' : `state.${state ?? 'connecting'}`)}
        </p>
      ) : null}
      {missing.length > 0 ? (
        <div className="space-y-2 rounded-lg bg-warning-soft px-3 py-2 text-[13px]">
          {missing.map((key) => (
            <p key={key}>{t(`missing.${key}`)}</p>
          ))}
          <a href={PORTAL} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-brand underline-offset-4 hover:underline">
            {t('portal')}
            <ExternalLink className="size-3" aria-hidden />
          </a>
        </div>
      ) : null}
      {on && !busy && (missing.length > 0 || state !== 'connected') ? (
        <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => void (canEdit && state === 'refused' ? load('PATCH', { live: true }) : load('GET'))}>
          {t('recheck')}
        </Button>
      ) : null}
    </SettingsGroup>
  );
}
