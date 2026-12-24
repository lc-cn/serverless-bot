'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import type { BotSettings } from '@/lib/bots/bot-settings';
import { errorText } from '@/lib/http/api-wire-error';
import { sendJson } from '@/lib/http/send-json';

/** 能识别“对方刚打开聊天”的平台 */
const WELCOME_PLATFORMS = ['telegram', 'wechat_mp'];

export function BotSettingsForm({ bot, canEdit }: { bot: { id: string; platform: string }; canEdit: boolean }) {
  const t = useTranslations('BotSettings');
  const url = `/api/bots/${encodeURIComponent(bot.id)}/settings`;
  const [form, setForm] = useState<BotSettings | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let stale = false;
    (async () => {
      const res = await fetch(url, { cache: 'no-store' }).catch(() => null);
      const data = await res?.json().catch(() => null);
      if (stale) return;
      if (res?.ok) setForm(data.settings);
      else setError(errorText(data, t('loadFailed')));
    })();
    return () => {
      stale = true;
    };
  }, [url, t]);

  if (!form) {
    return error ? (
      <Alert variant="destructive">
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    ) : null;
  }

  const set = (patch: Partial<BotSettings>) => setForm({ ...form, ...patch });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    if (await sendJson(url, 'PUT', form, t('saveFailed'))) toast.success(t('saved'));
    setBusy(false);
  };

  const texts = [
    ...(WELCOME_PLATFORMS.includes(bot.platform) ? [{ key: 'welcome', max: 2000 } as const] : []),
    { key: 'failureReply', max: 500 } as const,
    ...(form.aiDailyLimit > 0 ? [{ key: 'aiLimitReply', max: 500 } as const] : []),
  ];
  const switches = [
    // 其他平台只会推送 @ 机器人的群消息
    ...(bot.platform === 'telegram' ? (['groupMentionOnly'] as const) : []),
    'alertEmail' as const,
  ];

  return (
    <Card>
      <CardContent className="pt-6">
        <form onSubmit={submit}>
          <fieldset disabled={!canEdit || busy} className="space-y-6">
            <div className="space-y-2">
              <Label htmlFor="set-aiDailyLimit">{t('aiDailyLimit.label')}</Label>
              <Input
                id="set-aiDailyLimit"
                type="number"
                inputMode="numeric"
                min={0}
                max={10000}
                className="max-w-40"
                value={form.aiDailyLimit || ''}
                placeholder={t('aiDailyLimit.placeholder')}
                onChange={(e) => set({ aiDailyLimit: Math.max(0, Math.floor(Number(e.target.value) || 0)) })}
              />
              <p className="text-xs text-muted-foreground">{t('aiDailyLimit.hint')}</p>
            </div>
            {texts.map(({ key, max }) => (
              <div key={key} className="space-y-2">
                <Label htmlFor={`set-${key}`}>{t(`${key}.label`)}</Label>
                <Textarea
                  id={`set-${key}`}
                  rows={3}
                  maxLength={max}
                  value={form[key]}
                  placeholder={t(`${key}.placeholder`)}
                  onChange={(e) => set({ [key]: e.target.value })}
                />
                <p className="text-xs text-muted-foreground">{t(`${key}.hint`)}</p>
              </div>
            ))}
            {switches.map((key) => (
              <div key={key} className="flex items-start justify-between gap-4">
                <div className="space-y-1">
                  <Label htmlFor={`set-${key}`}>{t(`${key}.label`)}</Label>
                  <p className="text-xs text-muted-foreground">{t(`${key}.hint`)}</p>
                </div>
                <Switch id={`set-${key}`} checked={form[key]} onCheckedChange={(on) => set({ [key]: on })} />
              </div>
            ))}
            {canEdit ? (
              <div className="flex justify-end">
                <Button type="submit">
                  {busy ? <Loader2 className="mr-2 size-4 animate-spin" aria-hidden /> : null}
                  {t('save')}
                </Button>
              </div>
            ) : null}
          </fieldset>
        </form>
      </CardContent>
    </Card>
  );
}
