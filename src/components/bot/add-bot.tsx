'use client';

import { useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { ExternalLink, Loader2 } from 'lucide-react';
import { AdapterSetupGuide } from '@/components/adapter/adapter-setup-guide';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Overlay } from '@/components/ui/overlay';
import type { FormField } from '@/core/adapter';
import type { AdapterSetupGuideDefinition } from '@/core/adapter-setup-guide';
import { useRouter } from '@/i18n/navigation';
import { errorText } from '@/lib/http/api-wire-error';

export type AddBotPlatform = {
  platform: string;
  name: string;
  fields: FormField[];
  guide: AdapterSetupGuideDefinition | null;
};

/** 平台后台里能找到这些凭据的页面；文案在 AddBot.how / AddBot.open */
const PORTALS = {
  telegram: 'https://t.me/BotFather',
  wechat_mp: 'https://mp.weixin.qq.com',
  qq: 'https://q.qq.com',
  discord: 'https://discord.com/developers/applications',
} as const;
const isPortal = (platform: string): platform is keyof typeof PORTALS => platform in PORTALS;

function ConfigField({ field, value, onChange }: { field: FormField; value: string; onChange: (value: string) => void }) {
  const id = `bot-${field.name}`;
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{field.label}</Label>
      <Input
        id={id}
        type={field.type}
        autoComplete={field.type === 'password' ? 'new-password' : 'off'}
        required={field.required}
        value={value}
        placeholder={field.required ? undefined : field.placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

/** 选平台、粘贴凭据，接入后直接进机器人页面 */
export function AddBot({
  platforms,
  title: Title = 'h1',
  skippable = false,
}: {
  platforms: AddBotPlatform[];
  title?: 'h1' | 'h2';
  /** 首次登录时可以先跳过 */
  skippable?: boolean;
}) {
  const t = useTranslations('AddBot');
  const router = useRouter();
  const [platformId, setPlatformId] = useState(platforms[0]?.platform ?? '');
  const [name, setName] = useState('');
  const [config, setConfig] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<'connect' | 'skip' | null>(null);
  const [error, setError] = useState('');
  const [guideOpen, setGuideOpen] = useState(false);
  const platform = platforms.find((p) => p.platform === platformId);
  if (!platform) return null;

  /** 记下已经看过，之后登录不再自动进来 */
  const complete = () => fetch('/api/onboarding/complete', { method: 'POST' });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('connect');
    setError('');
    try {
      const res = await fetch(`/api/adapters/${platformId}/bots`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // 先不开启，设置好怎么回复再开始
        body: JSON.stringify({ name: name.trim(), config, enabled: false }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setError(errorText(data, t('failed')));
        setBusy(null);
        return;
      }
      await complete().catch(() => undefined);
      router.push(`/adapter/${platformId}/${data.bot.id}`);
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
      router.push('/dashboard');
      return;
    }
    setError(t('skipFailed'));
    setBusy(null);
  };

  const setField = (key: string) => (value: string) => setConfig((c) => ({ ...c, [key]: value }));
  const field = (f: FormField) => (
    <ConfigField key={`${platformId}-${f.name}`} field={f} value={config[f.name] ?? ''} onChange={setField(f.name)} />
  );

  return (
    <div className="mx-auto w-full max-w-xl space-y-7">
      <Title className="text-balance text-2xl font-semibold tracking-tight sm:text-3xl">{t('title')}</Title>

      <div className="grid grid-cols-2 gap-3" role="group" aria-label={t('platform')}>
        {platforms.map((p) => (
          <Button
            key={p.platform}
            type="button"
            variant="outline"
            className="h-14 justify-start whitespace-normal px-4 text-left text-base font-semibold aria-pressed:border-primary aria-pressed:bg-accent aria-pressed:text-accent-foreground"
            aria-pressed={p.platform === platformId}
            disabled={busy !== null}
            onClick={() => {
              setPlatformId(p.platform);
              setConfig({});
              setError('');
            }}
          >
            {p.name}
          </Button>
        ))}
      </div>

      <form onSubmit={submit} className="space-y-5">
        <div className="space-y-2">
          <p>{isPortal(platformId) ? t(`how.${platformId}`) : t('how.other')}</p>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm">
            {isPortal(platformId) ? (
              <a
                href={PORTALS[platformId]}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-medium text-primary underline-offset-4 hover:underline"
              >
                {t(`open.${platformId}`)}
                <ExternalLink className="size-3.5" aria-hidden />
              </a>
            ) : null}
            {platform.guide ? (
              <button
                type="button"
                className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                onClick={() => setGuideOpen(true)}
              >
                {t('guide')}
              </button>
            ) : null}
          </div>
        </div>

        {platform.fields.filter((f) => f.required).map(field)}

        <details key={platformId}>
          <summary className="w-fit cursor-pointer text-sm text-muted-foreground">{t('more')}</summary>
          <div className="mt-4 space-y-5">
            <div className="space-y-2">
              <Label htmlFor="bot-name">{t('name')}</Label>
              <Input
                id="bot-name"
                value={name}
                maxLength={100}
                placeholder={t(platformId === 'telegram' ? 'nameAuto' : 'namePlaceholder', { platform: platform.name })}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            {platform.fields.filter((f) => !f.required).map(field)}
          </div>
        </details>

        {error ? (
          <Alert variant="destructive">
            <AlertDescription className="break-words">{error}</AlertDescription>
          </Alert>
        ) : null}
        <Button type="submit" size="lg" className="w-full" disabled={busy !== null}>
          {busy === 'connect' ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
          {t(busy === 'connect' ? 'connecting' : 'submit')}
        </Button>
        {skippable ? (
          <div className="text-center">
            <Button type="button" variant="link" className="text-muted-foreground" disabled={busy !== null} onClick={skip}>
              {t('skip')}
            </Button>
          </div>
        ) : null}
      </form>

      {platform.guide ? (
        <Overlay isOpen={guideOpen} onClose={() => setGuideOpen(false)} title={t('guideTitle', { platform: platform.name })}>
          <AdapterSetupGuide guide={platform.guide} />
        </Overlay>
      ) : null}
    </div>
  );
}
