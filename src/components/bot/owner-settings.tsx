'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Loader2, Send } from 'lucide-react';
import { toast } from 'sonner';
import { TimeZoneSelect } from '@/components/schedule/time-zone';
import { RecipientPicker } from '@/components/schedule/recipient-picker';
import { HookField, hookWay, type HookWay } from './hook-field';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Segmented } from '@/components/ui/segmented';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import type { BotSettings } from '@/lib/bots/bot-settings';
import { canPush } from '@/lib/bots/platform-abilities';
import { hookKind } from '@/lib/bots/hook-notice';
import { sendJson } from '@/lib/http/send-json';
import { localTimeZone } from '@/lib/shared/time-zone';

type Change = (patch: Partial<BotSettings>) => void;
const DIGESTS = ['weekly', 'daily', 'off'] as const;
const HOOK_WAYS = ['wechat', 'group'] as const;
const DAYS = [1, 2, 3, 4, 5, 6, 0] as const;

/** 什么都不选时会告诉谁；via 是替它去说的那个机器人 */
export type AutoPlace = { name: string; via?: string } | null;

/** 有人等着回时通知谁 */
export function NotifyFields({ bot, settings, auto, set }: { bot: { id: string; platform: string }; settings: BotSettings; auto: AutoPlace; set: Change }) {
  const t = useTranslations('BotSettings.notify');
  const [busy, setBusy] = useState(false);
  const { notifyTo, notifyUrl, notifyAuto } = settings;
  const push = canPush(bot.platform);
  /** 没选别的，会自动告诉主人 */
  const byAuto = Boolean(auto && notifyAuto && !notifyTo && !notifyUrl.trim());
  const autoHint = auto ? t(auto.via ? 'autoVia' : 'autoOwn', { name: auto.name, via: auto.via ?? '' }) : '';
  /** 第一次填好收提醒的地方时，顺便每周发一次总结 */
  const first = !notifyTo && !notifyUrl.trim() && settings.digest === 'off';
  const zone = settings.hours || settings.aiDailyLimit ? {} : { timezone: localTimeZone() };
  const place = (patch: Partial<BotSettings>, filled: boolean) => set({ ...patch, ...(first && filled && { digest: 'weekly' as const, ...zone }) });
  const locale = useLocale();
  const [way, setWay] = useState<HookWay>(hookWay(notifyUrl) ?? (locale.startsWith('zh') ? 'wechat' : 'group'));
  /** 现在填的是哪一种：认不出来的，就是正在这一格里打的字 */
  const [typing, setTyping] = useState(way);
  const active = hookKind(notifyUrl) ? hookWay(notifyUrl)! : typing;
  /** 只是切过去看看，不改已经填好的 */
  const shown = way === active ? notifyUrl : '';
  const type = (url: string, to: HookWay) => {
    setWay(to);
    setTyping(to);
    place({ notifyUrl: url }, Boolean(url.trim()));
  };
  const bad = Boolean(notifyUrl.trim()) && !hookKind(notifyUrl);
  const test = async () => {
    setBusy(true);
    if (await sendJson(`/api/bots/${encodeURIComponent(bot.id)}/notify-test`, 'POST', { notifyTo, notifyUrl, notifyAuto }, t('testFailed'))) toast.success(t('tested'));
    setBusy(false);
  };
  return (
    <>
      {push ? (
        <div className="space-y-2">
          <RecipientPicker
            bot={bot}
            optional
            label={t('to')}
            value={notifyTo ?? { type: 'private', id: '', name: '' }}
            auto={auto && !notifyUrl.trim() ? { label: t('auto', { name: auto.name }), on: notifyAuto, onPick: (on) => set({ notifyTo: null, notifyAuto: on }) } : undefined}
            onChange={(to) => place({ notifyTo: to.id.trim() ? to : null }, Boolean(to.id.trim()))}
          />
          {byAuto ? <p className="text-xs text-muted-foreground">{autoHint}</p> : null}
        </div>
      ) : auto ? (
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <Label htmlFor="set-notifyAuto">{t('autoSwitch')}</Label>
            <p className="text-xs text-muted-foreground">{autoHint}</p>
          </div>
          <Switch id="set-notifyAuto" checked={notifyAuto && !notifyUrl.trim()} disabled={Boolean(notifyUrl.trim())} onCheckedChange={(on) => set({ notifyAuto: on })} />
        </div>
      ) : bot.platform === 'web' && !notifyUrl.trim() ? (
        <p className="text-sm text-muted-foreground">{t('webNone')}</p>
      ) : null}
      <div className="space-y-2">
        <p className="text-sm font-medium">{t(notifyTo && push ? 'also' : 'where')}</p>
        <Segmented label={t('where')} value={way} options={HOOK_WAYS.map((value) => ({ value, label: t(`ways.${value}`) }))} onChange={setWay} />
      </div>
      <HookField id="set-notifyUrl" way={way} value={shown} onChange={type} />
      {way !== active && notifyUrl.trim() ? <p className="text-xs text-muted-foreground">{t('nowTo', { way: t(`ways.${active}`) })}</p> : null}
      {auto && notifyAuto && !notifyTo && notifyUrl.trim() ? <p className="text-xs text-muted-foreground">{t('insteadOfAuto', { name: auto.name })}</p> : null}
      {notifyTo || byAuto || (notifyUrl.trim() && !bad) ? (
        <div className="space-y-2">
          <p className="text-sm font-medium">{t('digest')}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Segmented label={t('digest')} value={settings.digest} options={DIGESTS.map((value) => ({ value, label: t(`digests.${value}`) }))} onChange={(digest) => set({ digest, ...(settings.digest === 'off' && zone) })} />
            {settings.digest === 'off' || settings.hours ? null : <TimeZoneSelect value={settings.timezone} onChange={(timezone) => set({ timezone })} />}
          </div>
          <p className="text-xs text-muted-foreground">{t('digestHint')}</p>
        </div>
      ) : null}
      {notifyTo || byAuto || (notifyUrl.trim() && !bad) ? (
        <Button type="button" variant="outline" className="w-fit" disabled={busy || bad} onClick={() => void test()}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Send aria-hidden />}
          {t('test')}
        </Button>
      ) : null}
    </>
  );
}

/** 什么时候有人工回复 */
export function HoursFields({ settings, set }: { settings: BotSettings; set: Change }) {
  const t = useTranslations('BotSettings.hours');
  const c = useTranslations('Canvas');
  const week = useTranslations('Dashboard.schedule');
  const { hours, timezone } = settings;
  const patch = (x: Partial<NonNullable<BotSettings['hours']>>) => {
    if (!hours) return;
    const next = { ...hours, ...x };
    // 没改过的那句话里写着时间，跟着一起变
    set({ hours: hours.reply === t('default', { from: hours.from, to: hours.to }) && x.reply === undefined ? { ...next, reply: t('default', { from: next.from, to: next.to }) } : next });
  };
  return (
    <>
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <Label htmlFor="set-hours">{t('label')}</Label>
          <p className="text-xs text-muted-foreground">{t('hint')}</p>
        </div>
        <Switch id="set-hours" checked={Boolean(hours)} onCheckedChange={(on) => set({ hours: on ? { from: '09:00', to: '18:00', days: [1, 2, 3, 4, 5, 6, 0], reply: t('default', { from: '09:00', to: '18:00' }) } : null })} />
      </div>
      {hours ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Input type="time" className="w-32" aria-label={t('from')} value={hours.from} onChange={(e) => e.target.value && patch({ from: e.target.value })} />
            <span className="text-sm text-muted-foreground">{c('until')}</span>
            <Input type="time" className="w-32" aria-label={c('hoursEnd')} value={hours.to} onChange={(e) => e.target.value && patch({ to: e.target.value })} />
            <TimeZoneSelect value={timezone} onChange={(zone) => set({ timezone: zone })} />
          </div>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={c('daysLabel')}>
            {DAYS.map((day) => {
              const on = hours.days.includes(day);
              return (
                <Button key={day} type="button" size="sm" variant={on ? 'default' : 'outline'} aria-pressed={on} onClick={() => patch({ days: on ? hours.days.filter((x) => x !== day) : [...hours.days, day] })}>
                  {week(`weekday.${day}`)}
                </Button>
              );
            })}
          </div>
          <div className="space-y-2">
            <Label htmlFor="set-away">{t('reply')}</Label>
            <Textarea id="set-away" rows={2} required maxLength={500} value={hours.reply} onChange={(e) => patch({ reply: e.target.value })} />
          </div>
        </>
      ) : null}
    </>
  );
}
