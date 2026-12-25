'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { CircleCheck, CircleHelp, CircleX, ListChecks, Loader2 } from 'lucide-react';
import type { WechatMpAbilities } from '@/adapters/wechat-mp/bot';
import { Button } from '@/components/ui/button';
import { ErrorAlert, LoadingBlock } from '@/components/ui/page';
import { getJson, reason } from '@/lib/http/get-json';
import { FailureText } from './failure-notice';
import { SettingsGroup } from './settings-group';

/** 公众号有没有认证，能用的功能差很多：列出来，不能用的说明原因 */
export function WechatAbilities({ botId }: { botId: string }) {
  const t = useTranslations('WechatAbilities');
  const [abilities, setAbilities] = useState<WechatMpAbilities | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);

  const load = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      setAbilities((await getJson<{ abilities: WechatMpAbilities }>(`/api/bots/${encodeURIComponent(botId)}/wechat-abilities`, t('loadFailed'))).abilities);
    } catch (e) {
      setError(reason(e, t('loadFailed')));
    }
    setBusy(false);
    // 页面刷新时 t 会变，不用再查一遍
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [botId]);
  useEffect(() => void load(), [load]);

  const rows = abilities && [
    { key: 'reply', on: true },
    { key: 'image', on: !abilities.error },
    { key: 'push', on: abilities.push },
    { key: 'menu', on: abilities.menu },
  ] as const;

  return (
    <SettingsGroup icon={ListChecks} title={t('title')} hint={t('hint')}>
      {error ? <ErrorAlert error={error} /> : !rows ? <LoadingBlock label={t('loading')} lines={4} /> : null}
      {abilities?.error ? <FailureText error={abilities.error} /> : null}
      {rows ? (
        <ul className="space-y-3">
          {rows.map(({ key, on }) => {
            const Icon = on ? CircleCheck : on === null ? CircleHelp : CircleX;
            return (
              <li key={key} className="flex items-start gap-3 text-sm">
                <Icon className={on ? 'mt-0.5 size-4 shrink-0 text-success' : 'mt-0.5 size-4 shrink-0 text-muted-foreground'} aria-label={t(on ? 'yes' : on === null ? 'maybe' : 'no')} />
                <div className="min-w-0">
                  <p className="font-medium">{t(key)}</p>
                  <p className="text-xs text-muted-foreground">{on === null ? t('unknown') : t(`${key}${on ? 'On' : 'Off'}`)}</p>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
      {error || rows ? (
        <Button type="button" variant="outline" size="sm" className="w-fit" disabled={busy} onClick={() => void load()}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {t('recheck')}
        </Button>
      ) : null}
    </SettingsGroup>
  );
}
