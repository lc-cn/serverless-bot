'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Segmented } from '@/components/ui/segmented';
import { newStart, NOBODY, useJoinWords, useTags } from '@/components/canvas/kinds';
import { RecipientPicker } from '@/components/schedule/recipient-picker';
import { carryDraft } from '@/components/canvas/carried-draft';
import { useRouter } from '@/i18n/navigation';
import type { AutoReply, ReplyWhere } from '@/lib/bots/auto-reply';
import { answersButton } from '@/lib/bots/button-answers';
import { splitWords } from '@/lib/bots/match-words';
import { canPush, hasGroups } from '@/lib/bots/platform-abilities';
import { cleanExtras, hasExtras, type ReplyExtras } from '@/lib/bots/reply-extras';
import { asAskRule, asHumanRule, type Graph, type NodeData, type Recipient } from '@/lib/canvas/graph';
import { goodAsks, type AskItem } from '@/lib/customers/ask';
import { sendJson } from '@/lib/http/send-json';
import { AskFields, useAskItem } from './ask-fields';
import { draftContent, isLocked, ReplyFields, toDraft, type ReplyKind, type ReplyOptions, type SimpleReply } from './reply-fields';

/** 叫我来回、问几项资料：存成画布里的三四步，以后想加步骤可以在画布里打开 */
export type StepsRule = { id: string; name: string; enabled: boolean; graph: Graph };
const humanGraph = (words: string[], where: ReplyWhere, texts: string[], extras: ReplyExtras | undefined, call: Extract<NodeData, { kind: 'human' | 'notify' }>): Graph => ({
  nodes: [
    { id: 'n1', x: 0, y: 0, data: { ...newStart('message', words), where } },
    { id: 'n2', x: 360, y: 0, data: { kind: 'reply', texts, ...(hasExtras(extras) ? { extras } : {}) } },
    { id: 'n3', x: 720, y: 0, data: call },
  ],
  links: [
    { from: 'n1', out: 'out', to: 'n2' },
    { from: 'n2', out: 'out', to: 'n3' },
  ],
});

const askGraph = (words: string[], where: ReplyWhere, items: AskItem[], texts: string[], extras: ReplyExtras | undefined, call: Extract<NodeData, { kind: 'notify' }>): Graph => {
  const steps: NodeData[] = [
    { ...newStart('message', words), where },
    { kind: 'ask', items },
    { kind: 'reply', texts, ...(hasExtras(extras) ? { extras } : {}) },
    ...(call.to.id.trim() ? [call] : []),
  ];
  return {
    nodes: steps.map((data, i) => ({ id: `n${i + 1}`, x: i * 360, y: 0, data })),
    links: steps.slice(1).map((_, i) => ({ from: `n${i + 1}`, out: 'out' as const, to: `n${i + 2}` })),
  };
};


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
  answers,
  onDone,
  onCancel,
}: {
  bot: { id: string; platform: string };
  /** 不传时新建 */
  reply?: SimpleReply;
  /** 改“叫我来回”或“问几项资料”的那一条 */
  human?: StepsRule;
  /** 新建时先填好的例子 */
  initial?: { words: string[]; text: string; /** 叫主人来；stay：同时继续自动回复 */ human?: 'stop' | 'stay'; /** 问哪几项资料 */ asks?: AskItem[]; /** 能力库里的哪一个，想加步骤时在画布里打开 */ use?: string };
  options: ReplyOptions;
  /** 其他的回复，用来看按钮点了有没有人答 */
  answers: Parameters<typeof answersButton>[1];
  onDone: () => Promise<void>;
  onCancel: () => void;
}) {
  const t = useTranslations('ReplyRules');
  const f = useTranslations('ReplyFields');
  const base = `/api/bots/${encodeURIComponent(bot.id)}/replies`;
  const oldHuman = human ? asHumanRule(human.graph) : null;
  const oldAsk = human ? asAskRule(human.graph) : null;
  const old = oldHuman ?? oldAsk;
  const joinWords = useJoinWords();
  const wordList = useWordList();
  const oldWords = joinWords(reply?.words ?? old?.start.words ?? []);
  const [words, setWords] = useState(oldWords || joinWords(initial?.words ?? []));
  const [where, setWhere] = useState<ReplyWhere>(reply?.where ?? old?.start.where ?? 'all');
  const [kind, setKind] = useState<ReplyKind | 'human' | 'ask'>(oldAsk || initial?.asks ? 'ask' : oldHuman || initial?.human ? 'human' : (reply?.kind ?? 'text'));
  const askItem = useAskItem();
  const [asks, setAsks] = useState<AskItem[]>(() => oldAsk?.items ?? initial?.asks ?? [askItem('callName'), askItem('phone')]);
  /** 存成画布的那两种 */
  const inSteps = kind === 'human' || kind === 'ask';
  const [draft, setDraft] = useState(() => {
    const empty = toDraft([reply], options, f('defaultPrompt'));
    return old ? { ...empty, texts: old.texts, extras: old.extras ?? {} } : initial ? { ...empty, texts: [initial.text] } : empty;
  });
  /** 叫了我以后，机器人在这个会话里先停下 */
  const [stops, setStops] = useState(oldHuman?.stops ?? initial?.human !== 'stay');
  const tags = useTags();
  const [to, setTo] = useState<Recipient>(old?.to ?? NOBODY);
  const [busy, setBusy] = useState(false);
  const router = useRouter();

  /** 表单里现在填的，写成画布里的几步 */
  const toGraph = (): Graph => {
    const list = old && words === oldWords ? old.start.words : splitWords(words);
    const texts = draft.texts.map((x) => x.trim()).filter(Boolean);
    const extras = cleanExtras(draft.extras) ?? draft.extras;
    // 没有群的平台不分私聊和群
    if (kind === 'ask') return askGraph(list, hasGroups(bot.platform) ? 'private' : 'all', asks, texts.length ? texts : [''], extras, { kind: 'notify', to, text: tags.note });
    const call: Parameters<typeof humanGraph>[4] = stops ? { kind: 'human', to } : { kind: 'notify', to, text: tags.note, calls: true };
    const graph = humanGraph(list, where, texts.length ? texts : [''], extras, call);
    return kind === 'human' ? graph : { nodes: graph.nodes.slice(0, 2), links: graph.links.slice(0, 1) };
  };
  const openCanvas = () => {
    const page = `/adapter/${bot.platform}/${bot.id}/flow/${human ? human.id : `new?use=${initial!.use}`}`;
    const graph = toGraph();
    const said = graph.nodes[0].data.kind === 'start' ? graph.nodes[0].data.words : [];
    // 用触发的词当名称，几条“叫我来”放在一起也分得清
    carryDraft(page, { graph, name: said.length ? t('when', { words: wordList(said) }).slice(0, 100) : undefined });
    router.push(page);
  };

  // 修改时多半是改回复内容，光标放在它的末尾
  const editing = Boolean(reply || human);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    // 手指点的设备上不抢光标，不然键盘会弹出来盖住一半
    if (editing && window.matchMedia('(pointer: coarse)').matches) return;
    // 从例子里点进来时，弹窗还停在例子列表滚到的位置
    if (!editing) form.current?.closest('[data-overlay-body]')?.scrollTo({ top: 0 });
    const field = editing ? document.querySelector<HTMLTextAreaElement>('#rule-text-0,#rule-prompt') : null;
    field?.focus();
    field?.setSelectionRange(field.value.length, field.value.length);
  }, [editing]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (inSteps) {
      if (kind === 'ask' && !goodAsks(asks)) {
        toast.error(t('needAsks'));
        return;
      }
      const content = draftContent('text', draft, options.vendors);
      if (typeof content === 'string') {
        toast.error(f(content));
        return;
      }
      if (kind === 'human' && !stops && !to.id.trim()) {
        toast.error(t('needTo'));
        return;
      }
      setBusy(true);
      const url = `/api/bots/${encodeURIComponent(bot.id)}/canvases`;
      const saved = await sendJson(
        human ? `${url}/${human.id}` : url,
        human ? 'PATCH' : 'POST',
        { name: human?.name ?? t(kind === 'ask' ? 'askName' : 'humanName'), enabled: human?.enabled ?? true, graph: toGraph() },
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
    <form ref={form} onSubmit={submit} className="space-y-5">
      <div className="space-y-2">
        <Label htmlFor="rule-words">{t('whenLabel')}</Label>
        <Input
          id="rule-words"
          required={where === 'all' || kind === 'ask'}
          value={words}
          maxLength={1000}
          placeholder={t(kind === 'ask' ? 'wordsPlaceholderAsk' : kind === 'human' ? 'wordsPlaceholderHuman' : 'wordsPlaceholder')}
          onChange={(e) => setWords(e.target.value)}
        />
        <p className="text-xs text-muted-foreground">{t(kind === 'ask' ? 'wordsHint' : where !== 'all' ? 'wordsOptionalHint' : kind === 'human' ? 'wordsHintHuman' : 'wordsHint')}</p>
      </div>
      {kind === 'ask' ? null : !hasGroups(bot.platform) ? null : (
        <div className="space-y-2">
          <Label className="block">{t('whereLabel')}</Label>
          <Segmented
            label={t('whereLabel')}
            value={where}
            onChange={setWhere}
            options={(['all', 'private', 'group'] as const).map((value) => ({ value, label: t(`where.${value}`) }))}
          />
          {where === 'private' ? null : <p className="text-xs text-muted-foreground">{t(bot.platform === 'qq' ? 'groupHintQQ' : 'groupHint')}</p>}
        </div>
      )}
      <div className="space-y-4">
        {human ? null : (
        <div className="space-y-2">
          <Label className="block">{t('thenLabel')}</Label>
          <Segmented
            label={t('thenLabel')}
            value={kind}
            onChange={setKind}
            options={[
              { value: 'text', label: t('then.text') },
              { value: 'ai', label: t('then.ai'), disabled: !options.canUseAi },
              ...(reply ? [] : [{ value: 'ask' as const, label: t('then.ask') }, { value: 'human' as const, label: t('then.human') }]),
            ]}
          />
        </div>
        )}
        {kind === 'ask' ? <AskFields id="rule" items={asks} onChange={setAsks} /> : null}
        <ReplyFields
          id="rule"
          label={kind === 'ask' ? t('afterAsk') : undefined}
          bot={bot}
          kind={inSteps ? 'text' : kind}
          draft={draft}
          onChange={setDraft}
          options={options}
          reply={reply?.kind === kind ? reply : undefined}
          unanswered={(text) => !answersButton(text, answers, { id: reply?.id ?? human?.id, words: splitWords(words) })}
        />
        {kind === 'ask' && canPush(bot.platform) ? <RecipientPicker bot={bot} optional label={t('sendAnswers')} value={to} onChange={setTo} /> : null}
        {kind === 'ask' && hasGroups(bot.platform) ? <p className="text-xs text-muted-foreground">{t('askPrivate')}</p> : null}
        {kind === 'human' ? (
          <>
            {canPush(bot.platform) ? <RecipientPicker bot={bot} optional={stops} label={t('sendTo')} value={to} onChange={setTo} /> : null}
            <div className="space-y-2">
              {canPush(bot.platform) ? (
                <>
                  <Label className="block">{t('afterCall')}</Label>
                  <Segmented
                    label={t('afterCall')}
                    value={stops ? 'stop' : 'stay'}
                    onChange={(value) => setStops(value === 'stop')}
                    options={(['stop', 'stay'] as const).map((value) => ({ value, label: t(`call.${value}`) }))}
                  />
                </>
              ) : null}
              <p className="text-xs text-muted-foreground">{t(`callHint.${stops ? 'stop' : 'stay'}`)}{stops && to.id ? ` ${t('callHint.follow')}` : null}</p>
            </div>
          </>
        ) : null}
      </div>
      {/* 加了图片和按钮以后表单很长，保存一直看得到 */}
      <div className="sticky -bottom-2 -mx-2 flex flex-wrap justify-end gap-2 border-t border-border bg-popover px-2 pb-2 pt-3">
        {(human || initial?.use) && kind !== 'ai' ? (
          <Button type="button" variant="ghost" className="mr-auto" onClick={openCanvas}>
            {t('openCanvas')}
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
