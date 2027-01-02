'use client';

import { cn } from '@/lib/shared/utils';
import { useState, type FormEvent, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { ExternalLink, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { AdapterSetupGuide } from '@/components/adapter/adapter-setup-guide';
import { PlatformMark } from '@/components/bot/platform-mark';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Overlay } from '@/components/ui/overlay';
import { ErrorAlert, PageHeader } from '@/components/ui/page';
import type { FormField } from '@/core/adapter';
import type { AdapterSetupGuideDefinition } from '@/core/adapter-setup-guide';
import { useRouter } from '@/i18n/navigation';
import { errorText } from '@/lib/http/api-wire-error';
import { trackOneTrackClient } from '@/components/analytics/onetrack-bridge';
import type { BotUse } from '@/lib/bots/bot-settings';
import { isBotOn } from '@/lib/bots/is-bot-on';
import { AskUses, usesFor } from './add-bot-uses';
import { planTry } from './assistant/try-it';
import { ClawScan } from './claw-scan';
import { QQScan } from './qq-scan';
import { TelegramCreate } from './telegram-create';
import { usePlatformText } from './platform-text';

export type AddBotPlatform = {
  platform: string;
  name: string;
  fields: FormField[];
  guide: AdapterSetupGuideDefinition | null;
  /** 能扫码接入，手动填写作为备用 */
  scan: boolean;
  /** 能在 Telegram 里一键创建，填 Token 作为备用 */
  create: boolean;
};

/** 平台后台里能找到这些凭据的页面；文案在 AddBot.how / AddBot.open */
const PORTALS = {
  telegram: 'https://t.me/BotFather',
  wechat_mp: 'https://mp.weixin.qq.com',
  qq: 'https://q.qq.com',
  line: 'https://developers.line.biz/console/',
  discord: 'https://discord.com/developers/applications',
} as const;
/** 只要一个 Token，其余的我们自己填好 */
const ONLY_TOKEN = ['telegram', 'discord'];
const isPortal = (platform: string): platform is keyof typeof PORTALS => platform in PORTALS;

function ConfigField({ platform, field, value, onChange }: { platform: string; field: FormField; value: string; onChange: (value: string) => void }) {
  const id = `bot-${field.name}`;
  const text = usePlatformText();
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{text.label(platform, field)}</Label>
      <Input
        id={id}
        type={field.type}
        autoComplete={field.type === 'password' ? 'new-password' : 'off'}
        required={field.required}
        value={value}
        placeholder={field.required ? undefined : text.placeholder(platform, field)}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary-soft text-xs font-semibold tabular-nums text-brand" aria-hidden>
        {n}
      </span>
      <div className="min-w-0 flex-1 space-y-3">
        <h2 className="text-sm font-semibold leading-6">{title}</h2>
        {children}
      </div>
    </li>
  );
}

/** 选平台、粘贴凭据，接入后直接进机器人页面 */
export function AddBot({
  platforms,
  skippable = false,
}: {
  platforms: AddBotPlatform[];
  /** 首次登录时可以先跳过 */
  skippable?: boolean;
}) {
  const t = useTranslations('AddBot');
  const text = usePlatformText();
  const router = useRouter();
  const [platformId, setPlatformId] = useState(platforms[0]?.platform ?? '');
  const [name, setName] = useState('');
  const [config, setConfig] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<'connect' | 'skip' | null>(null);
  const [error, setError] = useState('');
  const [manual, setManual] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  /** 已经接好，正在问拿来做什么 */
  const [added, setAdded] = useState<string | null>(null);
  const platform = platforms.find((p) => p.platform === platformId);
  if (!platform) return null;

  /** 记下已经看过，之后登录不再自动进来 */
  const complete = () => fetch('/api/onboarding/complete', { method: 'POST' });

  const show = (botId: string, tab?: string) => router.push(`/adapter/${platformId}/${botId}${tab ? `?tab=${tab}` : ''}`);

  const open = async (botId: string) => {
    if (skippable) {
      trackOneTrackClient('onboarding_action', { action: 'complete', platform_adapter: platformId });
    }
    await complete().catch(() => undefined);
    // 只能拿来回答的平台不用问
    if (usesFor(platformId).length > 1) setAdded(botId);
    else show(botId, platformId === 'web' ? 'window' : undefined);
  };

  /** 扫码、一键创建的：以前接过、已经选过拿来做什么的，不再问一遍，免得把选过的冲掉 */
  const scanned = async (botId: string) => {
    const before = await fetch(`/api/bots/${encodeURIComponent(botId)}/uses`).then((res) => (res.ok ? res.json() : null)).catch(() => null);
    if (!before?.uses.length) return open(botId);
    toast.info(t(before.on ? 'existed' : 'existedOff', { name: before.name }));
    await complete().catch(() => undefined);
    show(botId);
  };

  /** 接的是他自己的微信，已经认得他了，直接去助手那一页 */
  const mine = async (botId: string) => {
    planTry(botId);
    await complete().catch(() => undefined);
    show(botId, 'assistant');
  };

  if (added) {
    const next = (uses: BotUse[]) => {
      // 只拿来自动发消息的，直接去建第一条
      if (uses.length === 1 && uses[0] === 'notices') return router.push(`/schedule/new?bot=${encodeURIComponent(added)}`);
      // 只做一件事的直接去设置它；好几件的先看概览
      show(added, uses.length !== 1 ? undefined : uses[0] === 'groups' ? 'groups' : uses[0] === 'self' ? 'assistant' : 'reply');
    };
    return <AskUses botId={added} platform={platformId} onDone={next} />;
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('connect');
    setError('');
    try {
      const res = await fetch(`/api/adapters/${platformId}/bots`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), config }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setError(errorText(data, t('failed')));
        setBusy(null);
        return;
      }
      if (data.existed) {
        toast.info(t(isBotOn(data.bot) ? 'existed' : 'existedOff', { name: data.bot.name }));
        await complete().catch(() => undefined);
        show(data.bot.id);
        return;
      }
      await open(data.bot.id);
    } catch {
      setError(t('failed'));
      setBusy(null);
    }
  };

  const skip = async () => {
    setBusy('skip');
    setError('');
    const res = await complete().catch(() => null);
    if (res?.ok) {
      trackOneTrackClient('onboarding_action', { action: 'skip', platform_adapter: platformId });
      router.push('/dashboard');
      return;
    }
    setError(t('skipFailed'));
    setBusy(null);
  };

  const setField = (key: string) => (value: string) => setConfig((c) => ({ ...c, [key]: value }));
  const field = (f: FormField) => (
    <ConfigField platform={platform.platform} key={`${platformId}-${f.name}`} field={f} value={config[f.name] ?? ''} onChange={setField(f.name)} />
  );

  /** 网页聊天是我们自己的，没有要去拿的凭据 */
  const isWeb = platformId === 'web';
  const skipButton = skippable ? (
    <Button type="button" size="lg" variant="ghost" className="max-sm:w-full" disabled={busy !== null} onClick={skip}>
      {t('skip')}
    </Button>
  ) : null;

  /** 不用自己去拿凭据的接法，文案在 AddBot.scan / AddBot.create */
  const quick = platformId === 'wechat_claw' ? 'claw' : platform.scan ? 'scan' : platform.create ? 'create' : null;
  const Quick = platform.scan ? QQScan : TelegramCreate;
  const guide = quick && !manual ? null : platform.guide;
  const portal = isPortal(platformId) ? platformId : null;
  const extra = platform.fields.filter((f) => !f.required);

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 xl:max-w-5xl 2xl:max-w-[88rem]">
      <PageHeader title={t('title')} description={t('description')} />

      <div className={cn('grid items-start gap-6 xl:grid-cols-[16rem_minmax(0,1fr)]', guide && '2xl:grid-cols-[16rem_minmax(0,1fr)_minmax(0,1fr)]')}>
      <Card className="gap-3 p-5">
        <h2 className="text-sm font-semibold" id="add-bot-platform">
          {t('platform')}
        </h2>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3 xl:grid-cols-1 xl:gap-2" role="group" aria-labelledby="add-bot-platform">
          {platforms.map((p) => (
            <button
              key={p.platform}
              type="button"
              className="flex min-h-14 min-w-0 flex-col items-start gap-2 xl:flex-row xl:items-center xl:gap-3 rounded-xl border border-border bg-card p-3 text-left text-sm font-medium transition-colors hover:border-primary-line focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60 aria-pressed:border-primary-line aria-pressed:bg-primary-soft aria-pressed:text-brand"
              aria-pressed={p.platform === platformId}
              disabled={busy !== null}
              onClick={() => {
                setPlatformId(p.platform);
                setConfig({});
                setManual(false);
                setError('');
                if (skippable) {
                  trackOneTrackClient('onboarding_action', { action: 'select_platform', platform_adapter: p.platform });
                }
              }}
            >
              <PlatformMark platform={p.platform} />
              <span className="min-w-0 break-words">{text.name(p.platform, p.name)}</span>
            </button>
          ))}
        </div>
      </Card>

      <Card className="p-5">
        {quick && !manual ? (
          <div className="space-y-5">
            <h2 className="text-sm font-semibold">{t(`${quick}.title`)}</h2>
            {quick === 'claw' ? <ClawScan onDone={mine} /> : <Quick onDone={scanned} />}
            {error ? <ErrorAlert error={error} /> : null}
            <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4 empty:hidden">
              {quick === 'claw' ? null : (
                <Button type="button" size="lg" variant="outline" className="max-sm:w-full" disabled={busy !== null} onClick={() => setManual(true)}>
                  {t(`${quick}.manual`)}
                </Button>
              )}
              {skipButton}
            </div>
          </div>
        ) : (
        <form onSubmit={submit}>
          <ol className="space-y-6">
            {portal ? (
              <Step n={1} title={t(`get.${portal}`)}>
                <p className="text-sm text-muted-foreground">{t(`how.${portal}`)}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <Button asChild variant="outline" size="sm">
                    <a href={PORTALS[portal]} target="_blank" rel="noopener noreferrer">
                      {t(`open.${portal}`)}
                      <ExternalLink aria-hidden />
                    </a>
                  </Button>
                  {platform.guide ? (
                    <Button type="button" variant="ghost" size="sm" className="2xl:hidden" onClick={() => setGuideOpen(true)}>
                      {t('guide')}
                    </Button>
                  ) : null}
                </div>
              </Step>
            ) : null}
            <Step n={portal ? 2 : 1} title={t(isWeb ? 'webTitle' : ONLY_TOKEN.includes(platformId) ? 'pasteToken' : 'paste')}>
              {isWeb ? <p className="text-sm text-muted-foreground">{t('webHow')}</p> : portal ? null : (
                <p className="text-sm text-muted-foreground">
                  {t('how.other')}{' '}
                  {platform.guide ? (
                    <button type="button" className="text-brand underline-offset-4 hover:underline 2xl:hidden" onClick={() => setGuideOpen(true)}>
                      {t('guide')}
                    </button>
                  ) : null}
                </p>
              )}
              {platform.fields.filter((f) => f.required).map(field)}
              {extra.map(field)}
              {ONLY_TOKEN.includes(platformId) ? null : (
                <div className="space-y-2">
                  <Label htmlFor="bot-name">{t('name')}</Label>
                  <Input
                    id="bot-name"
                    value={name}
                    maxLength={100}
                    placeholder={t(platformId === 'line' || platform.scan ? 'nameFromPlatform' : 'namePlaceholder', { platform: text.name(platform.platform, platform.name) })}
                    onChange={(e) => setName(e.target.value)}
                  />
                </div>
              )}
              {error ? <ErrorAlert error={error} /> : null}
              <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" size="lg" disabled={busy !== null} className="max-sm:w-full">
                  {busy === 'connect' ? <Loader2 className="animate-spin" aria-hidden /> : null}
                  {t(busy === 'connect' ? 'connecting' : 'submit')}
                </Button>
                {quick && quick !== 'claw' ? (
                  <Button type="button" size="lg" variant="ghost" className="max-sm:w-full" disabled={busy !== null} onClick={() => setManual(false)}>
                    {t(`${quick}.back`)}
                  </Button>
                ) : null}
                {skipButton}
              </div>
              <p className="text-xs text-muted-foreground">{t(['telegram', 'line', 'discord', 'web'].includes(platformId) ? `after.${platformId}` : platform.scan ? 'after.qq' : 'after.other')}</p>
            </Step>
          </ol>
        </form>
        )}
      </Card>
      {/* 宽屏上不用点开，边看边做 */}
      {guide ? (
        <Card className="gap-3 p-5 max-2xl:hidden">
          <h2 className="text-sm font-semibold">{t('guideTitle', { platform: text.name(platform.platform, platform.name) })}</h2>
          <AdapterSetupGuide guide={guide} />
        </Card>
      ) : null}
      </div>

      {platform.guide ? (
        <Overlay isOpen={guideOpen} onClose={() => setGuideOpen(false)} title={t('guideTitle', { platform: text.name(platform.platform, platform.name) })}>
          <AdapterSetupGuide guide={platform.guide} />
        </Overlay>
      ) : null}
    </div>
  );
}
