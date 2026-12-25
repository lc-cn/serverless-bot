'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { FlaskConical, SendHorizontal, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { hasGroups } from '@/lib/bots/platform-abilities';
import { runSandboxMessage } from '@/lib/sandbox/sandbox-client';
import { cn } from '@/lib/shared/utils';

type Line = { from: 'me' | 'bot' | 'note' | 'error'; text: string; by?: string };

/** 和真的聊天一样，机器人的话在右边 */
const LINE_CLASS: Record<Line['from'], string> = {
  me: 'mr-auto border border-border bg-card',
  bot: 'ml-auto border border-primary-line bg-primary-soft',
  note: 'mx-auto text-center text-xs text-muted-foreground',
  error: 'ml-auto border border-destructive/40 bg-card text-destructive',
};
const SAMPLES = ['hello', 'hours', 'price'] as const;

/** 不经过聊天平台，直接看机器人怎么回 */
export function TryChat({
  bot,
  dirty,
  onSave,
  nameOf,
  ready,
}: {
  bot: { id: string; platform: string };
  /** 有没保存的修改，发送前先保存 */
  dirty: boolean;
  onSave: () => Promise<boolean>;
  /** 是哪一条在回答 */
  nameOf: (flowId: string) => string | null;
  /** 已经选过怎么回答 */
  ready: boolean;
}) {
  const t = useTranslations('TryChat');
  const [text, setText] = useState('');
  const [where, setWhere] = useState<'private' | 'group'>('private');
  const [lines, setLines] = useState<Line[]>([]);
  const [busy, setBusy] = useState(false);
  /** 手机上平时收起，点右下角的按钮打开 */
  const [open, setOpen] = useState(false);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [lines.length, busy]);

  const send = async (content: string) => {
    if (!content || busy) return;
    setBusy(true);
    if (dirty && !(await onSave())) {
      setBusy(false);
      return;
    }
    setText('');
    setLines((l) => [...l, { from: 'me', text: content }]);
    let added: Line[];
    try {
      const reply = await runSandboxMessage(content, bot.id, { networkError: t('failed'), unknownError: t('failed') }, where === 'group');
      const by = reply.flowIds.map(nameOf).find(Boolean) ?? undefined;
      added = [
        ...reply.outbound.map((o): Line => ({ from: 'bot', text: o.text })),
        ...reply.errors.map((error): Line => ({ from: 'error', text: error })),
      ];
      if (added.length === 0) added = [{ from: 'note', text: t(where === 'group' && !content.includes('@') ? 'noReplyGroup' : 'noReply') }];
      else added[added.length - 1].by = by;
    } catch (err) {
      added = [{ from: 'error', text: err instanceof Error ? err.message : t('failed') }];
    }
    setLines((l) => [...l, ...added]);
    setBusy(false);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void send(text.trim());
  };

  return (
    <>
      {/* 手机上有没保存的修改时，把位置让给保存条 */}
      <Button type="button" className={cn('try-open fixed bottom-4 right-4 z-20 h-12 rounded-full px-5 shadow-surface-lg lg:hidden', dirty && 'hidden')} onClick={() => setOpen(true)}>
        <FlaskConical aria-hidden />
        {t('title')}
      </Button>
      <div
        className={cn('lg:sticky lg:top-4', open ? 'max-lg:fixed max-lg:inset-0 max-lg:z-50 max-lg:flex max-lg:items-end max-lg:bg-black/40' : 'max-lg:hidden')}
        onClick={(e) => e.target === e.currentTarget && setOpen(false)}
        onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
      >
        <Card className="flex w-full flex-col gap-0 overflow-hidden p-0 max-lg:h-[80dvh] max-lg:rounded-b-none lg:h-[min(38rem,calc(100dvh-12rem))]">
          <div className="flex items-start justify-between gap-2 border-b border-border px-4 py-3">
            <div>
              <h2 className="text-base font-semibold">{t('title')}</h2>
              <p className="text-xs text-muted-foreground">{t('hint')}</p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {hasGroups(bot.platform) ? (
                <Segmented
                  label={t('where')}
                  value={where}
                  onChange={setWhere}
                  options={(['private', 'group'] as const).map((value) => ({ value, label: t(value) }))}
                />
              ) : null}
              <Button type="button" variant="ghost" size="icon" className="lg:hidden" aria-label={t('close')} onClick={() => setOpen(false)}>
                <X />
              </Button>
            </div>
          </div>
          <div ref={list} className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto bg-muted p-4" aria-live="polite">
            {lines.length === 0 ? (
              <div className="m-auto max-w-64 space-y-3 text-center">
                <p className="text-sm text-muted-foreground">{t(ready ? 'intro' : 'introEmpty')}</p>
                <div className="flex flex-wrap justify-center gap-2">
                  {SAMPLES.map((key) => (
                    <button
                      key={key}
                      type="button"
                      disabled={busy}
                      className="min-h-8 rounded-full border border-border bg-card px-3 text-[13px] hover:border-primary focus-visible:outline-2 focus-visible:outline-ring"
                      onClick={() => void send(t(`sample.${key}`))}
                    >
                      {t(`sample.${key}`)}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            {lines.map((line, i) => (
              <div key={i} className="flex flex-col gap-1">
                <p className={cn('w-fit max-w-[85%] whitespace-pre-wrap break-words rounded-xl px-3 py-2 text-sm', LINE_CLASS[line.from])}>{line.text}</p>
                {line.by ? <p className="ml-auto text-[11px] text-muted-foreground">{t('by', { name: line.by })}</p> : null}
              </div>
            ))}
            {busy ? (
              <p className="ml-auto flex gap-1 rounded-xl border border-primary-line bg-primary-soft px-3 py-3" role="status" aria-label={t('waiting')}>
                {[0, 1, 2].map((i) => (
                  <span key={i} className="size-1.5 animate-pulse rounded-full bg-primary" style={{ animationDelay: `${i * 200}ms` }} />
                ))}
              </p>
            ) : null}
          </div>
          <form onSubmit={submit} className="space-y-2 border-t border-border p-3">
            <div className="flex gap-2">
              <Input
                value={text}
                maxLength={2000}
                aria-label={t('message')}
                placeholder={t(where === 'group' ? 'messageGroup' : 'message')}
                className="min-w-0 flex-1"
                onChange={(e) => setText(e.target.value)}
              />
              <Button type="submit" variant="outline" size="icon" aria-label={t('send')} title={t('send')} disabled={busy || !text.trim()}>
                <SendHorizontal />
              </Button>
            </div>
            {dirty ? <p className="text-xs text-muted-foreground">{t('savesFirst')}</p> : null}
          </form>
        </Card>
      </div>
    </>
  );
}
