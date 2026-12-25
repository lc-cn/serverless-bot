'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { SendHorizontal, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { canGreet, hasGroups } from '@/lib/bots/platform-abilities';
import type { ReplyButton } from '@/lib/bots/reply-extras';
import { runSandboxMessage } from '@/lib/sandbox/sandbox-client';
import { cn } from '@/lib/shared/utils';
import { SentExtras } from './reply-extras-fields';

type Line = { from: 'me' | 'bot' | 'notice' | 'note' | 'error'; text: string; image?: string; buttons?: ReplyButton[]; /** 写在下面的小字 */ by?: string };

/** 和真的聊天一样，机器人的话在右边 */
const LINE_CLASS: Record<Line['from'], string> = {
  me: 'mr-auto border border-border bg-card',
  bot: 'ml-auto border border-primary-line bg-primary-soft',
  notice: 'ml-auto border border-dashed border-input bg-card',
  note: 'mx-auto text-center text-xs text-muted-foreground',
  error: 'ml-auto border border-destructive/40 bg-card text-destructive',
};
const SAMPLE_CLASS = 'min-h-8 rounded-full border border-border bg-card px-3 text-[13px] hover:border-primary focus-visible:outline-2 focus-visible:outline-ring';
const SAMPLES = ['hello', 'hours', 'price'] as const;

/** 不经过聊天平台，直接看机器人怎么回 */
export function TryChat({
  bot,
  dirty,
  onSave,
  nameOf,
  ready,
  open,
  setOpen,
}: {
  bot: { id: string; platform: string };
  /** 有没保存的修改，发送前先保存 */
  dirty: boolean;
  onSave: () => Promise<boolean>;
  /** 是哪一条在回答 */
  nameOf: (flowId: string) => string | null;
  /** 已经选过怎么回答 */
  ready: boolean;
  /** 手机上平时收起，点标题旁的按钮打开 */
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const t = useTranslations('TryChat');
  const [text, setText] = useState('');
  const [where, setWhere] = useState<'private' | 'group'>('private');
  const [lines, setLines] = useState<Line[]>([]);
  const [busy, setBusy] = useState(false);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [lines.length, busy]);

  const send = async (content: string, shown = content) => {
    if (!content || busy) return;
    setBusy(true);
    if (dirty && !(await onSave())) {
      setBusy(false);
      return;
    }
    setText('');
    setLines((l) => [...l, { from: 'me', text: shown }]);
    let added: Line[];
    try {
      const reply = await runSandboxMessage(content, bot.id, { networkError: t('failed'), unknownError: t('failed') }, where === 'group');
      const by = reply.flowIds.map(nameOf).find(Boolean) ?? undefined;
      added = [
        ...reply.outbound.map((o): Line => ({ from: o.notice ? 'notice' : 'bot', text: o.text, image: o.image, buttons: o.buttons, by: o.notice ? t('noticeBy') : undefined })),
        ...reply.errors.map((error): Line => ({ from: 'error', text: error })),
      ];
      if (added.length === 0) added = [{ from: 'note', text: t(where === 'group' && !content.includes('@') ? 'noReplyGroup' : 'noReply') }];
      const last = added.findLast((line) => line.from === 'bot');
      if (last && by) last.by = t('by', { name: by });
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
      <div
        className={cn('lg:sticky lg:top-4', open ? 'max-lg:fixed max-lg:inset-0 max-lg:z-50 max-lg:flex max-lg:items-end max-lg:bg-black/40 md:max-lg:justify-end' : 'max-lg:hidden')}
        onClick={(e) => e.target === e.currentTarget && setOpen(false)}
        onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
      >
        <Card className="flex w-full flex-col gap-0 overflow-hidden bg-card! p-0 max-md:h-[80dvh] max-md:rounded-b-none md:max-lg:h-dvh md:max-lg:w-96 md:max-lg:rounded-r-none lg:h-[min(38rem,calc(100dvh-12rem))] 3xl:h-[min(52rem,calc(100dvh-12rem))]">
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
                <p className="text-sm text-muted-foreground">{t(!ready ? 'introEmpty' : dirty ? 'introDirty' : 'intro')}</p>
                <div className="flex flex-wrap justify-center gap-2">
                  {canGreet(bot.platform) && where === 'private' ? (
                    <button type="button" disabled={busy} className={SAMPLE_CLASS} onClick={() => void send('/start', t('sample.first'))}>
                      {t('sample.first')}
                    </button>
                  ) : null}
                  {SAMPLES.map((key) => (
                    <button
                      key={key}
                      type="button"
                      disabled={busy}
                      className={SAMPLE_CLASS}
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
                <SentExtras image={line.image} buttons={line.buttons} disabled={busy} onSay={(said) => void send(said)}>
                  {line.text || !line.image ? (
                    <p className={cn('w-fit whitespace-pre-wrap break-words rounded-xl px-3 py-2 text-sm', line.image || line.buttons ? 'max-w-full' : 'max-w-[85%]', LINE_CLASS[line.from])}>{line.text}</p>
                  ) : null}
                </SentExtras>
                {line.by ? <p className="ml-auto text-[11px] text-muted-foreground">{line.by}</p> : null}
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
              <Button type="submit" variant="outline" size={dirty ? 'default' : 'icon'} className="shrink-0" aria-label={t(dirty ? 'saveAndSend' : 'send')} title={t(dirty ? 'saveAndSend' : 'send')} disabled={busy || !text.trim()}>
                {dirty ? t('saveAndSend') : <SendHorizontal />}
              </Button>
            </div>
            {dirty ? <p className="text-xs text-muted-foreground">{t('savesFirst')}</p> : null}
          </form>
        </Card>
      </div>
  );
}
