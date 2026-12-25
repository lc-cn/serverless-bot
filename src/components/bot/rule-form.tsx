'use client';

import { useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Segmented } from '@/components/ui/segmented';
import { newStart, NOBODY } from '@/components/canvas/kinds';
import { RecipientPicker } from '@/components/schedule/recipient-picker';
import { Link } from '@/i18n/navigation';
import type { AutoReply, ReplyWhere } from '@/lib/bots/auto-reply';
import { canPush, hasGroups } from '@/lib/bots/platform-abilities';
import { asHumanRule, type Graph, type Recipient } from '@/lib/canvas/graph';
import { sendJson } from '@/lib/http/send-json';
import { draftContent, isLocked, ReplyFields, toDraft, type ReplyKind, type ReplyOptions, type SimpleReply } from './reply-fields';

/** 叫我来回：存成画布里的三步，以后想加步骤可以在画布里打开 */
export type HumanRule = { id: string; name: string; enabled: boolean; graph: Graph };
const humanGraph = (words: string[], where: ReplyWhere, texts: string[], to: Recipient): Graph => ({
  nodes: [
    { id: 'n1', x: 0, y: 0, data: { ...newStart('message', words), where } },
    { id: 'n2', x: 360, y: 0, data: { kind: 'reply', texts } },
    { id: 'n3', x: 720, y: 0, data: { kind: 'human', to } },
  ],
  links: [
    { from: 'n1', out: 'out', to: 'n2' },
    { from: 'n2', out: 'out', to: 'n3' },
  ],
});

const splitWords = (text: string) => text.split(/[,，、\n]+/).map((w) => w.trim()).filter(Boolean);

/** 「地址」「在哪」 */
export function useWordList() {
  const t = useTranslations('ReplyRules');
  return (words: string[]) => words.map((word) => t('quoted', { word })).join(t('or'));
}

/** 说到哪些词、回什么 */
export function RuleForm({
  bot,
  reply,
  human,
  initial,
  options,
  onDone,
  onCancel,
}: {
  bot: { id: string; platform: string };
  /** 不传时新建 */
  reply?: SimpleReply;
  /** 改“叫我来回”的那一条 */
  human?: HumanRule;
  /** 新建时先填好的例子 */
  initial?: { words: string[]; text: string; human?: boolean };
  options: ReplyOptions;
  onDone: () => Promise<void>;
  onCancel: () => void;
}) {
  const t = useTranslations('ReplyRules');
  const f = useTranslations('ReplyFields');
  const base = `/api/bots/${encodeURIComponent(bot.id)}/replies`;
  const old = human ? asHumanRule(human.graph) : null;
  const oldWords = (reply?.words ?? old?.start.words ?? []).join('，');
  const [words, setWords] = useState(oldWords || (initial?.words.join('，') ?? ''));
  const [where, setWhere] = useState<ReplyWhere>(reply?.where ?? old?.start.where ?? 'all');
  const [kind, setKind] = useState<ReplyKind | 'human'>(old || initial?.human ? 'human' : (reply?.kind ?? 'text'));
  const [draft, setDraft] = useState(() => {
    const empty = toDraft([reply], options, f('defaultPrompt'));
    return old ? { ...empty, texts: old.texts } : initial ? { ...empty, texts: [initial.text] } : empty;
  });
  const [to, setTo] = useState<Recipient>(old?.to ?? NOBODY);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (kind === 'human') {
      const content = draftContent('text', draft, options.vendors);
      if (typeof content === 'string') {
        toast.error(f(content));
        return;
      }
      setBusy(true);
      const list = old && words === oldWords ? old.start.words : splitWords(words);
      const texts = draft.texts.map((x) => x.trim()).filter(Boolean);
      const url = `/api/bots/${encodeURIComponent(bot.id)}/canvases`;
      const saved = await sendJson(
        human ? `${url}/${human.id}` : url,
        human ? 'PATCH' : 'POST',
        { name: human?.name ?? t('humanName'), enabled: human?.enabled ?? true, graph: humanGraph(list, where, texts, to) },
        t('saveFailed'),
      );
      if (saved) await onDone();
      setBusy(false);
      return;
    }
    const same = reply?.kind === kind;
    const locked = same && isLocked(reply, options);
    const content = locked ? {} : draftContent(kind, draft, options.vendors);
    if (typeof content === 'string') {
      toast.error(f(content));
      return;
    }
    setBusy(true);
    // 没动过的词原样保留，里面可能本来就有逗号
    const when = { where, ...(reply && words === oldWords ? { words: reply.words } : { words: splitWords(words) }) };
    const url = reply ? `${base}/${encodeURIComponent(reply.id)}` : base;
    // 换了回复方式等于换一条，由接口建好新的再删旧的
    const saved = same
      ? await sendJson(url, 'PATCH', { ...when, ...content }, t('saveFailed'))
      : await sendJson(base, 'POST', { ...when, replaces: reply?.id, reply: { kind, ...content } }, t('saveFailed'));
    if (saved) await onDone();
    setBusy(false);
  };

  return (
    <form onSubmit={submit} className="space-y-5">
      <div className="space-y-2">
        <Label htmlFor="rule-words">{t('whenLabel')}</Label>
        <Input
          id="rule-words"
          required={where === 'all'}
          value={words}
          maxLength={1000}
          placeholder={t('wordsPlaceholder')}
          onChange={(e) => setWords(e.target.value)}
        />
        <p className="text-xs text-muted-foreground">{t(where === 'all' ? 'wordsHint' : 'wordsOptionalHint')}</p>
      </div>
      {!hasGroups(bot.platform) ? null : (
        <div className="space-y-2">
          <Label className="block">{t('whereLabel')}</Label>
          <Segmented
            label={t('whereLabel')}
            value={where}
            onChange={setWhere}
            options={(['all', 'private', 'group'] as const).map((value) => ({ value, label: t(`where.${value}`) }))}
          />
        </div>
      )}
      <div className="space-y-4">
        <div className="space-y-2">
          <Label className="block">{t('thenLabel')}</Label>
          {human ? null : (<Segmented
            label={t('thenLabel')}
            value={kind}
            onChange={setKind}
            options={[
              { value: 'text', label: t('then.text') },
              { value: 'ai', label: t('then.ai'), disabled: !options.canUseAi },
              ...(reply ? [] : [{ value: 'human' as const, label: t('then.human') }]),
            ]}
          />)}
          {kind === 'human' ? <p className="text-[13px] text-muted-foreground">{t('humanHint')}</p> : null}
        </div>
        <ReplyFields
          id="rule"
          kind={kind === 'human' ? 'text' : kind}
          draft={draft}
          onChange={setDraft}
          options={options}
          reply={reply?.kind === kind ? reply : undefined}
        />
        {kind === 'human' && canPush(bot.platform) ? <RecipientPicker bot={bot} optional value={to} onChange={setTo} /> : null}
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        {human ? (
          <Button asChild variant="ghost" className="mr-auto">
            <Link href={`/adapter/${bot.platform}/${bot.id}/flow/${human.id}`}>{t('openCanvas')}</Link>
          </Button>
        ) : null}
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
          {t('cancel')}
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {t('save')}
        </Button>
      </div>
    </form>
  );
}

/** 在流程页面里写的复杂配置，用一句话说明它做什么 */
export function AdvancedText({ reply }: { reply: Extract<AutoReply, { kind: 'advanced' }> }) {
  const t = useTranslations('ReplyRules');
  const step = useTranslations('StepTypes.labels');
  const list = useWordList();
  const when = reply.conditions.map(({ type, pattern }) =>
    type === 'always' ? null : type === 'regex' ? t('matchesRegex', { pattern }) : t('says', { words: list([pattern]) }),
  );
  const conditions = when.every(Boolean) ? when.join(t('or')) : '';
  const names = reply.steps.slice(0, 3).map((type) => step(type)).join(t('and'));
  const actions =
    reply.agentName !== null
      ? t('askAgent', { name: reply.agentName })
      : names
        ? t(reply.steps.length > 3 ? 'doMore' : 'do', { steps: names })
        : t('doNothing');
  return (
    <>
      <p className="break-words font-medium">
        {t('advancedWhen', { event: t(`event.${reply.eventType}`), conditions: conditions ? t('andCondition', { conditions }) : '' })}
      </p>
      <p className="line-clamp-2 break-words text-muted-foreground">{actions}</p>
      <p className="break-words text-xs text-muted-foreground">
        {reply.name}
        {reply.elsewhere ? ` · ${t('elsewhere')}` : null}
        {reply.own ? null : ` · ${t('global')}`}
      </p>
    </>
  );
}
