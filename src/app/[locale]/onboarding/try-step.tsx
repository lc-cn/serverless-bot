'use client';

import { useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { BotConnection } from '@/components/bot/bot-connection';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { runSandboxMessage } from '@/lib/sandbox/sandbox-client';
import type { QuickStartBot } from './quick-start';

type Line = { from: 'me' | 'bot' | 'error'; text: string };

const LINE_CLASS: Record<Line['from'], string> = {
  me: 'ml-auto bg-primary text-primary-foreground',
  bot: 'mr-auto bg-muted',
  error: 'mr-auto border border-destructive/50 text-destructive',
};

export function TryStep({
  bot,
  sample,
  leaving,
  onFinish,
}: {
  bot: QuickStartBot;
  sample: string;
  leaving: boolean;
  onFinish: () => void;
}) {
  const t = useTranslations('Onboarding.try');
  const [text, setText] = useState(sample);
  const [lines, setLines] = useState<Line[]>([]);
  const [busy, setBusy] = useState(false);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    const content = text.trim();
    if (!content) return;
    setBusy(true);
    setText('');
    setLines((l) => [...l, { from: 'me', text: content }]);
    let added: Line[];
    try {
      const reply = await runSandboxMessage(content, bot.id, {
        networkError: t('failed'),
        unknownError: t('failed'),
      });
      added = [
        ...reply.outbound.map((o): Line => ({ from: 'bot', text: o.text })),
        ...reply.errors.map((error): Line => ({ from: 'error', text: error })),
      ];
      if (added.length === 0) added = [{ from: 'error', text: t('noReply') }];
    } catch (err) {
      added = [{ from: 'error', text: err instanceof Error ? err.message : t('failed') }];
    }
    setLines((l) => [...l, ...added]);
    setBusy(false);
  };

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">{t('sandboxHint')}</p>
        {lines.length > 0 ? (
          <div className="flex max-h-72 flex-col gap-2 overflow-y-auto rounded-lg border border-border p-3" aria-live="polite">
            {lines.map((line, i) => (
              <p key={i} className={`max-w-[85%] whitespace-pre-wrap break-words rounded-lg px-3 py-2 text-sm ${LINE_CLASS[line.from]}`}>
                {line.text}
              </p>
            ))}
          </div>
        ) : null}
        <form onSubmit={send} className="flex gap-2">
          <Input value={text} aria-label={t('message')} placeholder={t('message')} onChange={(e) => setText(e.target.value)} />
          <Button type="submit" disabled={busy || !text.trim()}>
            {busy ? <Loader2 className="size-4 animate-spin" aria-label={t('waiting')} /> : t('send')}
          </Button>
        </form>
      </div>
      <div className="space-y-2 border-t border-border pt-4">
        <p className="text-sm font-medium">{t('realTitle')}</p>
        <BotConnection platform={bot.platform} botId={bot.id} enabled={bot.enabled} canEdit />
      </div>
      <div className="flex justify-end">
        <Button type="button" disabled={leaving} onClick={onFinish}>
          {t('finish')}
        </Button>
      </div>
    </div>
  );
}
