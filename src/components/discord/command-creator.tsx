'use client';

import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Overlay } from '@/components/ui/overlay';
import { Segmented } from '@/components/ui/segmented';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';

const KINDS = ['slash', 'message', 'user'] as const;
type Kind = (typeof KINDS)[number];
type Command = { id: string; name: string; type: number; description: string; guildId: string };

/** Discord 用数字表示命令怎么用 */
const kindOf = (type: number): Kind => (type === 2 ? 'user' : type === 3 ? 'message' : 'slash');
const labelOf = ({ name, type }: Command) => (kindOf(type) === 'slash' ? `/${name}` : name);

/** Discord 自己的说明；没有时为空 */
async function errorIn(res: Response | null): Promise<string> {
  const { error } = ((await res?.json().catch(() => null)) ?? {}) as { error?: unknown };
  return typeof error === 'string' ? error : '';
}

export function DiscordCommandCreator({ bots }: { bots: { id: string; name: string }[] }) {
  const t = useTranslations('DiscordCommandCreator');
  const [botId, setBotId] = useState(bots[0].id);
  const [kind, setKind] = useState<Kind>('slash');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [withText, setWithText] = useState(true);
  const [guildId, setGuildId] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [commands, setCommands] = useState<Command[] | 'loading' | 'failed'>('loading');
  const [removing, setRemoving] = useState<Command | null>(null);

  /** 服务器编号写完整了才去查那里的命令 */
  const server = /^\d{17,20}$/.test(guildId) ? guildId : '';
  const slash = kind === 'slash';
  const typed = name.trim();
  const finalName = slash ? typed.replace(/^\//, '').toLowerCase() : typed;

  const load = useCallback(async () => {
    setCommands('loading');
    const res = await fetch(`/api/discord/commands?${new URLSearchParams({ botId, guildId: server })}`).catch(() => null);
    const data = res?.ok ? await res.json().catch(() => null) : null;
    return (data?.commands as Command[] | undefined) ?? 'failed';
  }, [botId, server]);
  useEffect(() => {
    let current = true;
    void load().then((list) => current && setCommands(list));
    return () => void (current = false);
  }, [load]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setResult(null);
    const res = await fetch('/api/discord/commands', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ botId, kind, name: finalName, description, guildId, textLabel: slash && withText ? t('textLabel') : undefined }),
    }).catch(() => null);
    const data = res?.ok ? await res.json().catch(() => null) : null;
    if (data?.command) {
      const made = data.command as Command;
      setResult({ ok: true, text: t('created', { name: labelOf(made) }) });
      setCommands((list) => (Array.isArray(list) ? [...list.filter((x) => x.id !== made.id), made] : list));
      setName('');
      setDescription('');
    } else {
      const detail = await errorIn(res);
      setResult({ ok: false, text: detail ? t('discordSays', { detail }) : t('failed') });
    }
    setBusy(false);
  };

  const remove = async (command: Command) => {
    setBusy(true);
    const query = new URLSearchParams({ botId, id: command.id, guildId: command.guildId });
    const res = await fetch(`/api/discord/commands?${query}`, { method: 'DELETE' }).catch(() => null);
    if (res?.ok) {
      setCommands((list) => (Array.isArray(list) ? list.filter((x) => x.id !== command.id) : list));
      toast.success(t('removed', { name: labelOf(command) }));
      setRemoving(null);
    } else toast.error(t('removeFailed'));
    setBusy(false);
  };

  return (
    <div className="grid items-start gap-4 lg:grid-cols-2">
      <Card className="gap-4 p-5">
        {bots.length > 1 ? (
          <div className="space-y-2">
            <Label htmlFor="command-bot">{t('bot')}</Label>
            <Select
              value={botId}
              onValueChange={(id) => {
                if (!id) return;
                setBotId(id);
                setResult(null);
              }}
            >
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
        <h2 className="text-base font-semibold">{t('listTitle')}</h2>
        {commands === 'loading' ? (
          <Loader2 className="size-5 animate-spin text-muted-foreground" aria-hidden />
        ) : commands === 'failed' ? (
          <div className="flex flex-wrap items-center gap-3 text-sm" role="alert">
            {t('loadFailed')}
            <Button type="button" variant="outline" size="sm" onClick={() => void load().then(setCommands)}>
              {t('retry')}
            </Button>
          </div>
        ) : commands.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('listEmpty')}</p>
        ) : (
          <ul className="divide-y divide-border">
            {commands.map((command) => (
              <li key={command.id} className="flex items-center gap-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-medium">{labelOf(command)}</p>
                  <p className="break-words text-xs text-muted-foreground">{command.description || t(`kind.${kindOf(command.type)}`)}</p>
                </div>
                <Button type="button" variant="ghost" size="icon" aria-label={`${t('remove')} ${labelOf(command)}`} onClick={() => setRemoving(command)}>
                  <Trash2 aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="p-5">
        <form onSubmit={submit} className="space-y-5">
          <h2 className="text-base font-semibold">{t('newTitle')}</h2>
          <Segmented
            label={t('kindLabel')}
            value={kind}
            onChange={(next) => {
              setKind(next);
              setResult(null);
            }}
            options={KINDS.map((value) => ({ value, label: t(`kind.${value}`) }))}
          />
          <div className="space-y-2">
            <Label htmlFor="command-name">{t('name')}</Label>
            <Input
              id="command-name"
              required
              maxLength={slash ? 33 : 32}
              value={name}
              placeholder={t(slash ? 'namePlaceholder' : 'menuNamePlaceholder')}
              aria-describedby="command-name-hint"
              onChange={(e) => setName(e.target.value)}
            />
            <p id="command-name-hint" className="text-sm text-muted-foreground">
              {slash ? t('nameHint', { name: finalName || t('nameExample') }) : t('menuNameHint', { name: finalName || '…' })}
            </p>
          </div>
          {slash ? (
            <>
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
            </>
          ) : null}
          <details>
            <summary className="w-fit cursor-pointer text-sm text-muted-foreground">{t('more')}</summary>
            <div className="mt-4 space-y-2">
              <Label htmlFor="command-guild">{t('guildId')}</Label>
              <Input
                id="command-guild"
                inputMode="numeric"
                pattern="\d*"
                value={guildId}
                placeholder={t('guildIdPlaceholder')}
                onChange={(e) => setGuildId(e.target.value.trim())}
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
            {busy && !removing ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {t('submit')}
          </Button>
        </form>
      </Card>

      <Overlay isOpen={removing !== null} onClose={() => setRemoving(null)} title={removing ? `${t('remove')} ${labelOf(removing)}` : ''}>
        {removing ? (
          <div className="space-y-4">
            <p className="text-sm">{t('confirmRemove', { name: labelOf(removing) })}</p>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setRemoving(null)}>
                {t('cancel')}
              </Button>
              <Button type="button" variant="destructive" disabled={busy} onClick={() => void remove(removing)}>
                {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
                {t('remove')}
              </Button>
            </div>
          </div>
        ) : null}
      </Overlay>
    </div>
  );
}
