'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { runSandboxMessage } from '@/lib/sandbox/sandbox-client';
import { cn } from '@/lib/shared/utils';

type Line = { from: 'me' | 'bot' | 'note' | 'error'; text: string };

const LINE_CLASS: Record<Line['from'], string> = {
  me: 'ml-auto bg-primary-soft text-foreground',
  bot: 'mr-auto border border-border bg-card',
  note: 'mx-auto text-center text-xs text-muted-foreground',
  error: 'mr-auto border border-destructive/40 bg-card text-destructive',
};

/** 不经过聊天平台，直接看机器人怎么回 */
export function TryChat({
  botId,
  dirty,
  onSave,
}: {
  botId: string;
  /** 有没保存的修改，发送前先保存 */
  dirty: boolean;
  onSave: () => Promise<boolean>;
}) {
  const t = useTranslations('TryChat');
  const [text, setText] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [busy, setBusy] = useState(false);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [lines.length, busy]);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    const content = text.trim() || t('sample');
    setBusy(true);
    if (dirty && !(await onSave())) {
      setBusy(false);
      return;
    }
    setText('');
    setLines((l) => [...l, { from: 'me', text: content }]);
    let added: Line[];
    try {
      const reply = await runSandboxMessage(content, botId, { networkError: t('failed'), unknownError: t('failed') });
      added = [
        ...reply.outbound.map((o): Line => ({ from: 'bot', text: o.text })),
        ...reply.errors.map((error): Line => ({ from: 'error', text: error })),
      ];
      if (added.length === 0) added = [{ from: 'note', text: t('noReply') }];
    } catch (err) {
      added = [{ from: 'error', text: err instanceof Error ? err.message : t('failed') }];
    }
    setLines((l) => [...l, ...added]);
    setBusy(false);
  };

  return (
    <Card className="flex h-[26rem] flex-col gap-0 overflow-hidden p-0 lg:sticky lg:top-0 lg:h-[min(34rem,calc(100dvh-8rem))]">
      <div className="border-b border-border px-4 py-3">
        <h2 className="text-base font-semibold">{t('title')}</h2>
        <p className="text-xs text-muted-foreground">{t('hint')}</p>
      </div>
      <div ref={list} className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto bg-muted p-4" aria-live="polite">
        {lines.map((line, i) => (
          <p key={i} className={cn('max-w-[85%] whitespace-pre-wrap break-words rounded-xl px-3 py-2 text-sm', LINE_CLASS[line.from])}>
            {line.text}
          </p>
        ))}
        {busy ? <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" aria-label={t('waiting')} /> : null}
      </div>
      <form onSubmit={send} className="flex gap-2 border-t border-border p-3">
        <Input
          value={text}
          maxLength={2000}
          aria-label={t('message')}
          placeholder={t('sample')}
          className="min-w-0 flex-1"
          onChange={(e) => setText(e.target.value)}
        />
        <Button type="submit" variant="outline" disabled={busy}>
          {t(dirty ? 'saveAndSend' : 'send')}
        </Button>
      </form>
    </Card>
  );
}
