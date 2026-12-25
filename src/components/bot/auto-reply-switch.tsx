'use client';

import { useOptimistic, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Switch } from '@/components/ui/switch';
import { useRouter } from '@/i18n/navigation';
import { sendJson } from '@/lib/http/send-json';
import { useRefresh } from './use-refresh';

/** 暂停或恢复一个机器人的自动回复。暂停时消息照样收下 */
export function AutoReplySwitch({
  bot,
  on,
  label = false,
  waiting = 0,
}: {
  bot: { id: string; platform: string; name: string; enabled: boolean };
  on: boolean;
  /** 开关旁边显示文字 */
  label?: boolean;
  /** 停着的时候来了、还没人回的有几个人；恢复后机器人不会补答 */
  waiting?: number;
}) {
  const t = useTranslations('AutoReplySwitch');
  const refresh = useRefresh();
  const router = useRouter();
  const [busy, start] = useTransition();
  const [checked, setChecked] = useOptimistic(on);

  const change = (next: boolean) =>
    start(async () => {
      setChecked(next);
      const saved =
        (await sendJson(`/api/bots/${encodeURIComponent(bot.id)}/auto-reply`, 'PUT', { on: next }, t('failed'))) &&
        // 以前停用的机器人和平台断开了，恢复时重新接上
        (!next || bot.enabled || (await sendJson(`/api/adapters/${bot.platform}/bots/${bot.id}`, 'PUT', { enabled: true }, t('failed'))));
      if (!saved) return;
      if (next && waiting > 0) {
        toast.warning(t('resumed'), {
          duration: 10_000,
          description: t('stillWaiting', { count: waiting }),
          action: { label: t('see'), onClick: () => router.push(`/adapter/${bot.platform}/${bot.id}?tab=chat`) },
        });
      } else toast.success(t(next ? 'resumed' : 'paused'));
      refresh();
    });

  const control = <Switch checked={checked} disabled={busy} aria-label={t('named', { name: bot.name })} onCheckedChange={change} />;
  return label ? (
    <label className="flex items-center gap-2.5 text-sm font-medium">
      <span className="max-sm:sr-only">{t('label')}</span>
      {control}
    </label>
  ) : (
    control
  );
}
