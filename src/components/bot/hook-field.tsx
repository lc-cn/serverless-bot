'use client';

import { useTranslations } from 'next-intl';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { hookKind, wechatAddress, wechatKey } from '@/lib/bots/hook-notice';
import { cn } from '@/lib/shared/utils';

export type HookWay = 'wechat' | 'group';
export const hookWay = (address: string): HookWay | null => (address.trim() ? (hookKind(address) === 'wechat' ? 'wechat' : 'group') : null);
/** 填的能不能用：选了个人微信就只认 SendKey，选了群就只认群机器人的地址 */
export const hookReady = (way: HookWay, address: string) => hookKind(address) !== null && hookWay(address) === way;

/** 提醒发到哪个地址：个人微信填 SendKey，群填群机器人的地址 */
export function HookField({ id, way, value, onChange }: { id: string; way: HookWay; value: string; onChange: (address: string) => void }) {
  const t = useTranslations('BotSettings.notify');
  const wechat = way === 'wechat';
  const bad = Boolean(value.trim()) && !hookReady(way, value);
  const link = (chunks: React.ReactNode) => (
    <a href="https://sct.ftqq.com/" target="_blank" rel="noreferrer" className="text-primary underline underline-offset-2">
      {chunks}
    </a>
  );
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{t(wechat ? 'wechatKey' : 'groupUrl')}</Label>
      <Input
        id={id}
        inputMode={wechat ? 'text' : 'url'}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        maxLength={500}
        value={wechat ? wechatKey(value) : value}
        placeholder={t(wechat ? 'wechatPlaceholder' : 'urlPlaceholder')}
        aria-invalid={bad}
        aria-describedby={`${id}-hint`}
        onChange={(e) => onChange(wechat ? wechatAddress(e.target.value) : e.target.value)}
      />
      <div id={`${id}-hint`} className="space-y-1 text-xs text-muted-foreground">
        {bad ? <p className="text-destructive">{t(wechat ? 'wechatBad' : 'urlBad')}</p> : null}
        {wechat ? (
          <>
            <p>{t.rich('wechatHow', { link })}</p>
            <p>{t('wechatLimits')}</p>
          </>
        ) : bad ? null : (
          <p className={cn(hookKind(value) === 'dingtalk' && 'text-foreground')}>{t(hookKind(value) === 'dingtalk' ? 'dingtalk' : 'urlHint')}</p>
        )}
      </div>
    </div>
  );
}
