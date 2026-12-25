'use client';

import { type FormEvent, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';

/** Discord 的文字参数 */
const STRING_OPTION = 3;

/** Discord 的报错可能是对象，字段级的原因在 errors 里 */
function discordMessage(error: unknown): string {
  if (typeof error === 'string') return error;
  const { message } = (error ?? {}) as { message?: unknown };
  return typeof message === 'string' ? message : '';
}

export function DiscordCommandCreator({ bots }: { bots: { id: string; name: string }[] }) {
  const t = useTranslations('DiscordCommandCreator');
  const [botId, setBotId] = useState(bots[0].id);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [withText, setWithText] = useState(true);
  const [guildId, setGuildId] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setResult(null);
    const command = {
      name: name.trim().replace(/^\//, '').toLowerCase(),
      description: description.trim(),
      options: withText ? [{ type: STRING_OPTION, name: 'text', description: t('textLabel'), required: true }] : [],
    };
    try {
      const res = await fetch('/api/discord/commands', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ botId, scope: guildId.trim() ? 'guild' : 'global', guildId: guildId.trim(), command }),
      });
      if (res.ok) {
        setResult({ ok: true, text: t('created', { name: command.name }) });
      } else {
        const detail = discordMessage((await res.json().catch(() => null))?.error);
        setResult({ ok: false, text: detail ? t('discordSays', { detail }) : t('failed') });
      }
    } catch {
      setResult({ ok: false, text: t('failed') });
    }
    setBusy(false);
  };

  return (
    <Card>
      <CardContent className="p-6">
        <form onSubmit={submit} className="space-y-5">
          {bots.length > 1 ? (
            <div className="space-y-2">
              <Label htmlFor="command-bot">{t('bot')}</Label>
              <Select value={botId} onValueChange={(id) => id && setBotId(id)}>
                <SelectTrigger id="command-bot">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {bots.map((b) => (
                    <SelectItem key={b.id} value={b.id}>
                      {b.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          <div className="space-y-2">
            <Label htmlFor="command-name">{t('name')}</Label>
            <Input
              id="command-name"
              required
              maxLength={33}
              value={name}
              placeholder={t('namePlaceholder')}
              aria-describedby="command-name-hint"
              onChange={(e) => setName(e.target.value)}
            />
            <p id="command-name-hint" className="text-sm text-muted-foreground">
              {t('nameHint', { name: name.trim().replace(/^\//, '').toLowerCase() || t('nameExample') })}
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="command-description">{t('description')}</Label>
            <Input
              id="command-description"
              required
              maxLength={100}
              value={description}
              placeholder={t('descriptionPlaceholder')}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
          <div className="flex items-center justify-between gap-4">
            <div>
              <Label htmlFor="command-text">{t('withText')}</Label>
              <p className="text-sm text-muted-foreground">{t('withTextHint')}</p>
            </div>
            <Switch id="command-text" checked={withText} onCheckedChange={setWithText} />
          </div>
          <details>
            <summary className="w-fit cursor-pointer text-sm text-muted-foreground">{t('more')}</summary>
            <div className="mt-4 space-y-2">
              <Label htmlFor="command-guild">{t('guildId')}</Label>
              <Input
                id="command-guild"
                inputMode="numeric"
                value={guildId}
                placeholder={t('guildIdPlaceholder')}
                onChange={(e) => setGuildId(e.target.value)}
              />
              <p className="text-sm text-muted-foreground">{t('guildIdHint')}</p>
            </div>
          </details>
          {result ? (
            <Alert variant={result.ok ? 'success' : 'destructive'} role={result.ok ? 'status' : 'alert'}>
              <AlertDescription>{result.text}</AlertDescription>
            </Alert>
          ) : null}
          <Button type="submit" disabled={busy}>
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {t('submit')}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
