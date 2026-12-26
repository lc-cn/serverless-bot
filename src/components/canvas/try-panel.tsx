'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2, X } from 'lucide-react';
import { FailureText } from '@/components/bot/failure-notice';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { SentExtras } from '@/components/bot/reply-extras-fields';
import type { ReplyButton } from '@/lib/bots/reply-extras';
import { startOf, type Graph } from '@/lib/canvas/graph';
import type { TryResult } from '@/lib/canvas/run';
import { sendJson } from '@/lib/http/send-json';
import { cn } from '@/lib/shared/utils';
import { useEditor } from './editor-context';
import { useDescribe } from './kinds';

/** 这几种判断要真的聊天才知道 */
const PRETEND: string[] = ['media', 'hours', 'people', 'place', 'role', 'tag'];

type Line = { from: 'me' | 'bot' | 'note' | 'error'; text: string; image?: string; buttons?: ReplyButton[] };
const LINE_CLASS: Record<Line['from'], string> = {
  me: 'mr-auto border border-border bg-card',
  bot: 'ml-auto border border-primary-line bg-primary-soft',
  note: 'mx-auto text-center text-xs text-muted-foreground',
  error: 'ml-auto border border-destructive/40 bg-card text-destructive',
};

/** 不用保存，直接看它走哪条路、回什么 */
export function TryPanel({ graph, sample, setRun, onClose }: { graph: Graph; sample: string; setRun: (path: string[] | null) => void; onClose: () => void }) {
  const t = useTranslations('Canvas');
  const { bot, problems, connected } = useEditor();
  const start = startOf(graph);
  const { event, at } = start.data;
  const [text, setText] = useState(event === 'request' ? '' : sample);
  const [lines, setLines] = useState<Line[]>([]);
  /** 正在问资料，下一句话是回答 */
  const [waiting, setWaiting] = useState<TryResult['waiting']>();
  /** 从第一句话起走过的 */
  const trail = useRef<string[]>([]);
  const [busy, setBusy] = useState(false);
  /** 时间、身份、标签这些在这里没有真的，由自己假装 */
  const [pretend, setPretend] = useState<Record<string, boolean | undefined>>({});
  const describe = useDescribe();
  const asks = graph.nodes.flatMap(({ id, data: d }) => {
    const by = d.kind === 'check' ? (d.by ?? 'words') : 'words';
    return connected.has(id) && PRETEND.includes(by) ? [{ id, text: describe(d).text, real: by === 'hours', usual: by === 'place' && start.data.where === 'group' }] : [];
  });
  const list = useRef<HTMLDivElement>(null);
  const name = t('sampleName');
  const group = t('sampleGroup');
  /** 要写点什么才能开始；进群申请的理由可以空着 */
  const writes = event === 'message' || event === 'request' || waiting !== undefined;

  // 改了图就从头试
  useEffect(() => setWaiting(undefined), [graph]);
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [lines.length, busy]);

  const go = async (said: string) => {
    const first: Line =
      event === 'message' || waiting ? { from: 'me', text: said } : { from: 'note', text: event === 'time' ? t('timeCame', { time: at.repeat === 'once' && at.date ? `${at.date} ${at.time}` : at.time }) : t(`happened.${event}`, { name }) };
    setLines((l) => [...l, first, ...(event === 'request' && !waiting && said ? [{ from: 'me' as const, text: said }] : [])]);
    setText('');
    setRun(null);
    setBusy(true);
    const result = await sendJson<TryResult>(`/api/bots/${encodeURIComponent(bot.id)}/canvases/try`, 'POST', { graph, text: said, name, group, waiting, pretend: Object.fromEntries(asks.flatMap((x) => (pretend[x.id] === undefined ? [] : [[x.id, pretend[x.id]]]))) }, t('tryFailed'));
    setBusy(false);
    if (!result) return;
    setWaiting(result.waiting);
    trail.current = [...(waiting ? trail.current : []), ...result.path];
    setRun(result.matched ? [start.id, ...trail.current] : []);
    if (!result.matched) {
      setLines((l) => [...l, { from: 'note', text: t('notMatched') }]);
      return;
    }
    const steps = result.path.flatMap((id) => graph.nodes.find((n) => n.id === id)?.data ?? []);
    // 这些在这里不会真的做，写出来免得以为没有这一步
    const did = steps.flatMap((data): Line[] => {
      const note = (text: string): Line[] => [{ from: 'note', text }];
      switch (data.kind) {
        case 'wait':
          return note(t('waited', { seconds: data.seconds }));
        case 'later':
          return note(t('did.later', { time: t(`${data.unit}s`, { count: data.amount }) }));
        case 'approve':
          return note(t(data.accept ? 'did.accept' : 'did.refuse'));
        case 'recall':
          return note(t('did.recall'));
        case 'moderate':
          return note(t(data.remove ? 'did.remove' : 'did.mute'));
        case 'tag':
          return note(t(data.op === 'add' ? 'did.tag' : 'did.untag', { tag: data.tag }));
        default:
          return [];
      }
    });
    const told = steps.flatMap((data) => (data.kind === 'notify' || data.kind === 'forward' || (data.kind === 'human' && data.to.id) ? [{ name: data.to.name || data.to.id, as: data.kind }] : []));
    const asked = steps.some((data) => data.kind === 'human');
    const added = result.sent.map(({ text, image, buttons, elsewhere }): Line => {
      if (!elsewhere) return { from: 'bot', text, image, buttons };
      const { name = '', as } = told.shift() ?? {};
      return { from: 'note', text: as === 'forward' ? t('did.forward', { name }) : t('sentTo', { name, text }) };
    });
    if (asked) added.push({ from: 'note', text: t('asked') });
    if (result.error) added.push({ from: 'error', text: result.error });
    else if (result.passed && result.waiting) added.push({ from: 'note', text: t('passed') }, { from: 'bot', text: result.waiting.asking.left[0].question });
    else if (result.passed) added.push({ from: 'note', text: t('passed') });
    else if (did.length + added.length === 0) added.push({ from: 'note', text: t('nothingSent') });
    setLines((l) => [...l, ...did, ...added]);
  };

  const unfinished = problems.size > 0;
  return (
    <section
      aria-label={t('try')}
      className="absolute inset-x-0 bottom-0 z-30 flex h-[min(26rem,72%)] flex-col gap-3 rounded-t-2xl border border-border bg-card p-4 shadow-surface-lg max-stage:sm:inset-y-0 max-stage:sm:left-auto max-stage:sm:h-auto max-stage:sm:w-88 max-stage:lg:w-120 max-stage:sm:rounded-none stage:inset-x-auto stage:top-20 stage:right-3.5 stage:bottom-3.5 stage:h-auto stage:max-h-[35rem] stage:w-82 stage:rounded-2xl stage:3xl:w-94 stage:3xl:max-h-[48rem]"
    >
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">{t('try')}</h2>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={t('close')} onClick={onClose}>
          <X />
        </Button>
      </div>
      <div ref={list} className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto rounded-xl bg-muted p-3" aria-live="polite">
        {lines.length === 0 ? (
          <p className="m-auto text-center text-xs text-muted-foreground">{t(unfinished ? 'finishFirst' : writes ? 'tryHint' : 'tryStartHint')}</p>
        ) : null}
        {lines.map((line, i) => (
          <SentExtras key={i} image={line.image} buttons={line.buttons} disabled={busy || unfinished || !writes} onSay={(said) => void go(said)}>
            {line.text || !line.image ? (
              <div className={cn('rounded-xl px-3 py-2 text-sm break-words whitespace-pre-wrap', line.image || line.buttons ? 'max-w-full' : 'max-w-[88%]', LINE_CLASS[line.from])}>
                {line.from === 'error' ? <FailureText error={line.text} /> : line.text}
              </div>
            ) : null}
          </SentExtras>
        ))}
        {busy ? <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" aria-label={t('running')} /> : null}
      </div>
      {asks.length ? (
        <fieldset className="max-h-32 shrink-0 space-y-1.5 overflow-y-auto">
          <legend className="mb-1 text-xs text-muted-foreground">{t('pretend')}</legend>
          {asks.map(({ id, text, real, usual }) => (
            <div key={id} className="flex items-center justify-between gap-2 text-[13px]">
              <span className="min-w-0 break-words">{text}</span>
              <span className="shrink-0">
              <Segmented
                label={text}
                value={pretend[id] === undefined ? (real ? 'real' : usual ? 'yes' : 'no') : pretend[id] ? 'yes' : 'no'}
                onChange={(x) => setPretend((now) => ({ ...now, [id]: x === 'real' ? undefined : x === 'yes' }))}
                options={(['real', 'yes', 'no'] as const).filter((x) => real || x !== 'real').map((x) => ({ value: x, label: x === 'real' ? t('now') : t(`outPlain.${x}`) }))}
              />
              </span>
            </div>
          ))}
        </fieldset>
      ) : null}
      <form onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void go(text.trim());
      }} className="flex gap-2">
        {writes ? (
          <Input className="min-w-0 flex-1" aria-label={t(event === 'request' && !waiting ? 'reasonText' : 'tryText')} placeholder={event === 'request' && !waiting ? t('reasonText') : undefined} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} />
        ) : null}
        <Button type="submit" variant="outline" className={writes ? 'h-auto self-stretch' : 'flex-1'} disabled={busy || unfinished || (writes && event !== 'request' && !text.trim())}>
          {t(writes ? 'send' : 'begin')}
        </Button>
      </form>
    </section>
  );
}
