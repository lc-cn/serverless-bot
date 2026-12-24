'use client';

import { useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { AdapterSetupGuideCard } from '@/components/adapter/adapter-setup-guide';
import { BotConnection } from '@/components/bot/bot-connection';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { FormField } from '@/core/adapter';
import { errorText } from '@/lib/http/api-wire-error';
import type { QuickStartBot, QuickStartPlatform } from './quick-start';

function ConfigField({
  field,
  value,
  onChange,
}: {
  field: FormField;
  value: string;
  onChange: (value: string) => void;
}) {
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
        placeholder={field.placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
      {field.description ? <p className="text-xs text-muted-foreground">{field.description}</p> : null}
    </div>
  );
}

export function ConnectStep({
  platforms,
  bots,
  bot,
  onBot,
  onCreated,
  onNext,
}: {
  platforms: QuickStartPlatform[];
  bots: QuickStartBot[];
  bot: QuickStartBot | null;
  onBot: (bot: QuickStartBot | null) => void;
  onCreated: (bot: QuickStartBot) => void;
  onNext: () => void;
}) {
  const t = useTranslations('Onboarding.connect');
  const [platformId, setPlatformId] = useState(platforms[0]?.platform ?? '');
  const [name, setName] = useState('');
  const [config, setConfig] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const platform = platforms.find((p) => p.platform === platformId);

  if (bot) {
    return (
      <div className="space-y-4">
        <p className="text-sm">{t('using', { name: bot.name })}</p>
        <BotConnection platform={bot.platform} botId={bot.id} enabled={bot.enabled} canEdit />
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => onBot(null)}>
            {t('chooseAnother')}
          </Button>
          <Button type="button" onClick={onNext}>
            {t('next')}
          </Button>
        </div>
      </div>
    );
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await fetch(`/api/adapters/${platformId}/bots`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim() || platform?.name, config }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setError(errorText(data, t('failed')));
        return;
      }
      const { id, name: savedName, platform: savedPlatform, enabled } = data.bot as QuickStartBot;
      // 清空凭证，返回后不会用同一个 Token 再建一个
      setConfig({});
      setName('');
      onCreated({ id, name: savedName, platform: savedPlatform, enabled });
    } catch {
      setError(t('failed'));
    } finally {
      setBusy(false);
    }
  };

  const fields = platform?.fields ?? [];
  const setField = (key: string) => (value: string) => setConfig((c) => ({ ...c, [key]: value }));
  const optional = fields.filter((f) => !f.required);

  return (
    <div className="space-y-6">
      {bots.length > 0 ? (
        <div className="space-y-2">
          <p className="text-sm font-medium">{t('existing')}</p>
          <div className="flex flex-wrap gap-2">
            {bots.map((b) => (
              <Button key={b.id} type="button" variant="outline" onClick={() => onBot(b)}>
                <span className="max-w-48 truncate">{b.name}</span>
              </Button>
            ))}
          </div>
          <p className="pt-2 text-sm font-medium">{t('orNew')}</p>
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="group" aria-label={t('platform')}>
        {platforms.map((p) => (
          <Button
            key={p.platform}
            type="button"
            variant={p.platform === platformId ? 'default' : 'outline'}
            aria-pressed={p.platform === platformId}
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

      {platform?.guide ? (
        <details key={platformId} className="group">
          <summary className="cursor-pointer text-sm font-medium text-primary underline-offset-4 hover:underline">
            {t('howTo', { platform: platform.name })}
          </summary>
          <div className="mt-3">
            <AdapterSetupGuideCard guide={platform.guide} />
          </div>
        </details>
      ) : null}

      <form onSubmit={submit} className="space-y-4">
        {fields
          .filter((f) => f.required)
          .map((f) => (
            <ConfigField key={`${platformId}-${f.name}`} field={f} value={config[f.name] ?? ''} onChange={setField(f.name)} />
          ))}
        <details key={platformId}>
          <summary className="cursor-pointer text-sm text-muted-foreground">{t('more')}</summary>
          <div className="mt-3 space-y-4">
            <div className="space-y-2">
              <Label htmlFor="bot-name">{t('name')}</Label>
              <Input
                id="bot-name"
                value={name}
                maxLength={100}
                placeholder={platform?.name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            {optional.map((f) => (
              <ConfigField key={`${platformId}-${f.name}`} field={f} value={config[f.name] ?? ''} onChange={setField(f.name)} />
            ))}
          </div>
        </details>
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <div className="flex justify-end">
          <Button type="submit" disabled={busy || !platform}>
            {busy ? <Loader2 className="mr-2 size-4 animate-spin" aria-hidden /> : null}
            {t('submit')}
          </Button>
        </div>
      </form>
    </div>
  );
}
