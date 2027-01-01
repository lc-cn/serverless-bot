'use client';

import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Users } from 'lucide-react';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import type { BotUse } from '@/lib/bots/bot-settings';
import { sendJson } from '@/lib/http/send-json';
import { SettingsGroup } from '../settings-group';
import { useRefresh } from '../use-refresh';

/** 这个机器人管不管群：只决定有没有“群管理”这个标签 */
export function UsesSwitch({ botId, uses, anyOn, canEdit }: { botId: string; uses: BotUse[]; /** 有卡片开着，标签一直在 */ anyOn: boolean; canEdit: boolean }) {
  const t = useTranslations('Groups.uses');
  const id = useId();
  const refresh = useRefresh();
  const [busy, setBusy] = useState(false);
  const on = anyOn || uses.includes('groups');
  const change = async (next: boolean) => {
    setBusy(true);
    // 以前没问过的机器人，都是拿来回答的
    const rest = uses.length ? uses.filter((x) => x !== 'groups') : (['answer'] as const);
    if (await sendJson(`/api/bots/${encodeURIComponent(botId)}/uses`, 'PUT', { uses: next ? [...rest, 'groups'] : rest }, t('failed'))) refresh();
    setBusy(false);
  };
  return (
    <SettingsGroup icon={Users} title={t('title')} hint={t('hint')}>
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <Label htmlFor={id}>{t('label')}</Label>
          <p className="text-xs text-muted-foreground">{t(anyOn ? 'anyOn' : 'about')}</p>
        </div>
        <Switch id={id} checked={on} disabled={!canEdit || busy || anyOn} onCheckedChange={(next) => void change(next)} />
      </div>
    </SettingsGroup>
  );
}
