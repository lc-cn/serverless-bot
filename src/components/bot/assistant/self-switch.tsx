'use client';

import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { AlarmClock, Info } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import type { BotUse } from '@/lib/bots/bot-settings';
import { sendJson } from '@/lib/http/send-json';
import { SettingsGroup } from '../settings-group';
import { useRefresh } from '../use-refresh';

/** 主人自己也用它当助手。别人来找它的照旧 */
export function SelfSwitch({ botId, uses, onlyMe, canEdit }: { botId: string; uses: BotUse[]; /** 别人来找它不回答 */ onlyMe: boolean; canEdit: boolean }) {
  const t = useTranslations('Assistant.self');
  const id = useId();
  const refresh = useRefresh();
  const [busy, setBusy] = useState(false);
  const on = uses.includes('self');
  const others = uses.some((x) => x === 'answer' || x === 'groups');
  const change = async (next: boolean) => {
    setBusy(true);
    // 别人来找它照常回答：没问过用途的、只发自动消息的也一样
    const rest = uses.filter((x) => x !== 'self');
    if (!others) rest.unshift('answer');
    if (await sendJson(`/api/bots/${encodeURIComponent(botId)}/uses`, 'PUT', { uses: [...rest, ...(next ? ['self'] : [])] }, t('failed'))) {
      if (!next) toast.success(t('turnedOff'));
      refresh();
    }
    setBusy(false);
  };
  if (!on)
    return (
      <SettingsGroup icon={AlarmClock} title={t('startTitle')} hint={t('off')}>
        <div>
          <Button type="button" disabled={!canEdit || busy} onClick={() => void change(true)}>
            {t('start')}
          </Button>
        </div>
      </SettingsGroup>
    );
  return (
    <SettingsGroup icon={AlarmClock} title={t('title')} hint={t('hint')}>
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <Label htmlFor={id}>{t('label')}</Label>
          <p className="text-xs text-muted-foreground">{t(onlyMe ? 'only' : 'on')}</p>
        </div>
        <Switch id={id} checked={on} disabled={!canEdit || busy} onCheckedChange={(next) => void change(next)} />
      </div>
    </SettingsGroup>
  );
}

/** 只给自己用时，下面设好的回答别人用不上。说清楚，并能当场改 */
export function OnlyMeNotice({ botId, uses, canEdit }: { botId: string; uses: BotUse[]; canEdit: boolean }) {
  const t = useTranslations('Assistant.self');
  const refresh = useRefresh();
  const [busy, setBusy] = useState(false);
  const open = async () => {
    setBusy(true);
    if (await sendJson(`/api/bots/${encodeURIComponent(botId)}/uses`, 'PUT', { uses: [...uses, 'answer'] }, t('failed'))) refresh();
    setBusy(false);
  };
  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-2xl bg-warning-soft px-4 py-3 text-sm" role="status">
      <Info className="size-5 shrink-0 text-warning" aria-hidden />
      <p className="min-w-0 flex-1 basis-56">{t('onlyMe')}</p>
      {canEdit ? (
        <Button type="button" size="sm" disabled={busy} onClick={() => void open()}>
          {t('openToOthers')}
        </Button>
      ) : null}
    </div>
  );
}
