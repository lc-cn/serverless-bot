'use client';

import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { BellRing } from 'lucide-react';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import type { BotUse } from '@/lib/bots/bot-settings';
import { sendJson } from '@/lib/http/send-json';
import { SettingsGroup } from '../settings-group';
import { useRefresh } from '../use-refresh';

/** 主人自己也用它当助手。别人来找它的照旧 */
export function SelfSwitch({ botId, uses, canEdit }: { botId: string; uses: BotUse[]; canEdit: boolean }) {
  const t = useTranslations('Assistant.self');
  const id = useId();
  const refresh = useRefresh();
  const [busy, setBusy] = useState(false);
  const on = uses.includes('self');
  const others = uses.some((x) => x === 'answer' || x === 'groups');
  const only = on && !others;
  const change = async (next: boolean) => {
    setBusy(true);
    // 别人来找它照常回答：没问过用途的、只发自动消息的也一样
    const rest = uses.filter((x) => x !== 'self');
    if (!others) rest.unshift('answer');
    if (await sendJson(`/api/bots/${encodeURIComponent(botId)}/uses`, 'PUT', { uses: [...rest, ...(next ? ['self'] : [])] }, t('failed'))) refresh();
    setBusy(false);
  };
  return (
    <SettingsGroup icon={BellRing} title={t('title')} hint={t('hint')}>
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <Label htmlFor={id}>{t('label')}</Label>
          <p className="text-xs text-muted-foreground">{t(only ? 'only' : on ? 'on' : 'off')}</p>
        </div>
        <Switch id={id} checked={on} disabled={!canEdit || busy} onCheckedChange={(next) => void change(next)} />
      </div>
    </SettingsGroup>
  );
}
