'use client';

import { Fragment, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowDown, ArrowUp, ArrowUpDown, CalendarClock, ChevronRight, MessageSquareText, Pencil, Plus, Settings2, Sparkles, Trash2, type LucideIcon, Hand } from 'lucide-react';
import { toast } from 'sonner';
import { EventPicker } from '@/components/canvas/event-picker';
import { lookOf, useDescribe } from '@/components/canvas/kinds';
import { TemplateCard } from '@/components/canvas/library';
import { useTemplates, type Template } from '@/components/canvas/templates';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Overlay } from '@/components/ui/overlay';
import { Switch } from '@/components/ui/switch';
import { Link, useRouter } from '@/i18n/navigation';
import type { AutoReply } from '@/lib/bots/auto-reply';
import { canGreet } from '@/lib/bots/platform-abilities';
import { inOrder } from '@/lib/bots/reply-order';
import type { ReplyExtras } from '@/lib/bots/reply-extras';
import { asAskRule, asHumanRule, findProblems, startOf, stepsOf, takesAll, type Graph } from '@/lib/canvas/graph';
import { cardOfTemplate } from '@/lib/groups/cards';
import { sendJson } from '@/lib/http/send-json';
import { useExtrasText } from './reply-extras-fields';
import type { ReplyOptions, SimpleReply } from './reply-fields';
import { AdvancedText, RuleForm, useWordList } from './rule-form';

export type BotFlow = { id: string; name: string; enabled: boolean; graph: Graph };

/** 说到什么词就回一句话，用简单的表单就够了，不用打开画布 */
const SIMPLE = ['service', 'faq', 'menu', 'signup'];
/** 一条都没有时先给几个例子 */
const EXAMPLES = 4;

type Dialog =
  | { type: 'pick' }
  | { type: 'add'; initial?: React.ComponentProps<typeof RuleForm>['initial'] }
  | { type: 'edit'; reply: SimpleReply }
  | { type: 'editHuman'; flow: BotFlow }
  | { type: 'delete'; name: string; url: string }
  | null;

function Row({
  icon: Icon,
  children,
  actions,
  onOpen,
}: {
  icon: LucideIcon;
  children: React.ReactNode;
  actions: React.ReactNode;
  /** 点这一行就打开；键盘和读屏用旁边的编辑按钮 */
  onOpen?: () => void;
}) {
  return (
    <li className="relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm hover:bg-muted">
      {onOpen ? <button type="button" tabIndex={-1} aria-hidden className="absolute inset-0 rounded-xl" onClick={onOpen} /> : null}
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-brand" aria-hidden>
        <Icon className="size-4" />
      </span>
      <div className="pointer-events-none relative min-w-0 flex-1 space-y-0.5 [&_a]:pointer-events-auto">{children}</div>
      <div className="relative flex shrink-0 items-center gap-1 pointer-coarse:gap-2.5">{actions}</div>
    </li>
  );
}

/** 遇到特定情况时怎么做：说到某些词就回一句话，或者自己搭的几步 */
export function SpecialCases({
  bot,
  replies,
  usual,
  flows,
  order,
  schedules,
  options,
  canEdit,
  managesGroups,
  onChanged,
}: {
  bot: { id: string; platform: string };
  replies: AutoReply[];
  /** 平时由 AI 回答时，它什么都能接 */
  usual?: AutoReply;
  flows: BotFlow[];
  /** 主人排过的先后 */
  order: string[];
  /** 用这个机器人的定时消息有几条，在“定时消息”里改 */
  schedules: number;
  options: ReplyOptions;
  canEdit: boolean;
  managesGroups: boolean;
  onChanged: () => Promise<void>;
}) {
  const t = useTranslations('SpecialCases');
  const r = useTranslations('ReplyRules');
  const router = useRouter();
  const list = useWordList();
  const describe = useDescribe();
  const extrasText = useExtrasText();
  const c = useTranslations('Canvas');
  /** 写了什么，带没带图片和按钮 */
  const said = (text: string, extras: ReplyExtras | undefined) => {
    const more = extrasText(extras);
    return text && more ? c('withExtras', { text, extras: more }) : text || more;
  };
  const { templates } = useTemplates(bot.platform, { modelId: '', canUseAi: options.canUseAi });
  const [dialog, setDialog] = useState<Dialog>(null);
  const [busy, setBusy] = useState(false);
  /** 正在调先后时排成的样子 */
  const [moved, setMoved] = useState<string[] | null>(null);

  const base = `/api/bots/${encodeURIComponent(bot.id)}`;
  const flowPage = (id: string) => `/adapter/${bot.platform}/${bot.id}/flow/${id}`;
  const empty = replies.length === 0 && flows.length === 0 && schedules === 0;
  if (!canEdit && empty) return null;

  const run = async (request: Promise<unknown>) => {
    setBusy(true);
    if (await request) {
      await onChanged();
      setDialog(null);
    }
    setBusy(false);
  };
  const toggle = (url: string, enabled: boolean) => void run(sendJson(url, 'PATCH', { enabled }, r('saveFailed')));

  const open = (template: Template) => {
    if (template.id === 'daily') return router.push(`/schedule/new?example=morning&bot=${encodeURIComponent(bot.id)}`);
    const card = managesGroups ? cardOfTemplate(bot.platform, template.id) : undefined;
    if (card) {
      setDialog(null);
      return router.push(`/adapter/${bot.platform}/${bot.id}?tab=groups&card=${card}`);
    }
    if (!SIMPLE.includes(template.id)) return router.push(`${flowPage('new')}?use=${template.id}`);
    const reply = template.graph.nodes.find((n) => n.data.kind === 'reply')?.data;
    const asks = template.graph.nodes.find((n) => n.data.kind === 'ask')?.data;
    setDialog({
      type: 'add',
      initial: { use: template.id, words: startOf(template.graph).data.words, text: reply?.kind === 'reply' ? reply.texts[0] : '', human: template.id === 'service' ? 'stop' : undefined, asks: asks?.kind === 'ask' ? asks.items : undefined },
    });
  };

  const deleteButton = (name: string, url: string) => (
    <Button type="button" variant="ghost" size="icon-sm" aria-label={t('deleteNamed', { name })} title={t('delete')} onClick={() => setDialog({ type: 'delete', name, url })}>
      <Trash2 />
    </Button>
  );

  /** 说到某些词的流程先于关键词规则，不挑内容的排在最后；列表和运行的先后一致 */
  const isLast = ({ graph }: BotFlow) => {
    const { event, words } = startOf(graph).data;
    return event !== 'message' || words.length === 0;
  };
  const isEvent = ({ graph }: BotFlow) => startOf(graph).data.event !== 'message';
  type Item = { id: string; early: boolean; name: string; takesAll: boolean; row: () => React.ReactNode };
  const fromFlow = (flow: BotFlow): Item => ({ id: flow.id, early: !isLast(flow), name: flow.name, takesAll: flow.enabled && takesAll(flow.graph), row: () => flowRow(flow) });
  const fromReply = (reply: AutoReply): Item => ({ id: reply.id, early: reply.early, name: reply.name, takesAll: false, row: () => replyRow(reply) });
  const isMessage = (reply: AutoReply) => reply.kind !== 'advanced' || reply.eventType === 'message';
  const messageFlows = flows.filter((flow) => !isEvent(flow));
  const rules = replies.filter(isMessage).map(fromReply);
  /** 只管一部分人或一种聊天的，在全都管的前面 */
  const isWide = ({ graph }: BotFlow) => {
    const { where, people } = startOf(graph).data;
    return where === 'all' && !people?.length;
  };
  const late = messageFlows.filter(isLast);
  /** 没排过时的先后 */
  const usualOrder = [
    ...messageFlows.filter((flow) => !isLast(flow)).map(fromFlow),
    ...rules.filter((x) => x.early),
    ...late.filter((flow) => !isWide(flow)).map(fromFlow),
    ...late.filter(isWide).map(fromFlow),
    ...rules.filter((x) => !x.early),
  ];
  const items = inOrder(usualOrder, moved ?? order, (x) => x);
  /** 排在它后面的都轮不到 */
  const taker = items.findIndex((x) => x.takesAll);
  const shift = (at: number, by: -1 | 1) => {
    const ids = items.map((x) => x.id);
    [ids[at], ids[at + by]] = [ids[at + by], ids[at]];
    setMoved(ids);
  };
  const saveOrder = async () => {
    setBusy(true);
    const done = !moved || (await sendJson(`${base}/order`, 'PUT', { ids: moved }, r('saveFailed')));
    if (done) {
      await onChanged();
      setMoved(null);
    }
    setBusy(false);
  };
  /** 调先后时，右边换成上移和下移 */
  const actionsOf = (id: string, name: string, usually: React.ReactNode) => {
    const at = items.findIndex((x) => x.id === id);
    if (!moved || at < 0) return usually;
    const moves = [
      { by: -1, Icon: ArrowUp, key: 'moveUp' },
      { by: 1, Icon: ArrowDown, key: 'moveDown' },
    ] as const;
    return moves.map(({ by, Icon, key }) => (
      <Button
        key={key}
        type="button"
        variant="outline"
        size="icon-sm"
        disabled={busy || !items[at + by]}
        aria-label={t(key, { name })}
        title={t(key, { name })}
        onClick={() => shift(at, by)}
      >
        <Icon />
      </Button>
    ));
  };
  const flowRow = (flow: BotFlow) => {
    const url = `${base}/canvases/${flow.id}`;
    const unfinished = findProblems(flow.graph, bot.platform).length;
    const start = startOf(flow.graph).data;
    const { label, text } = describe(start);
    const human = asHumanRule(flow.graph);
    const ask = asAskRule(flow.graph);
    /** 用简单的表单就能改 */
    const simple = human ?? ask;
    const name = simple ? r(simple.start.words.length ? 'when' : 'whenAny', { words: list(simple.start.words) }) : flow.name;
    const steps = stepsOf(flow.graph);
    const fork = steps.findIndex((data) => data.kind === 'check');
    // 分了岔就写到分岔为止，后面走哪边要看对方说什么
    const shown = steps.slice(0, fork < 0 ? 3 : Math.min(3, fork + 1));
    const does =
      shown
        .map((data) => (data.kind === 'check' ? ((data.by ?? 'words') === 'words' && (data.match ?? 'contains') === 'contains' ? t('fork', { words: list(data.words) }) : t('forkOn', { question: describe(data).text })) : data.kind === 'reply' && describe(data).text ? t('replies', { text: describe(data).text }) : (describe(data).text || describe(data).label).replace(/[。.，,！!]+$/, '')))
        .join(t('next')) + (fork < 0 && steps.length > shown.length ? t('more', { count: steps.length }) : '');
    // 分岔后面会通知谁，也写出来
    const told = fork < 0 ? undefined : flow.graph.nodes.map((n) => n.data).find((d) => d.kind === 'notify');
    return (
      <Row
        key={flow.id}
        onOpen={canEdit && !moved ? () => (simple ? setDialog({ type: 'editHuman', flow }) : router.push(flowPage(flow.id))) : undefined}
        icon={lookOf(start).icon}
        actions={actionsOf(
          flow.id,
          name,
          <>
            {canEdit ? (
              <>
                {simple ? (
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={t('editNamed', { name })} title={t('edit')} onClick={() => setDialog({ type: 'editHuman', flow })}>
                    <Pencil />
                  </Button>
                ) : (
                  <Button asChild variant="ghost" size="icon-sm">
                    <Link href={flowPage(flow.id)} aria-label={t('editNamed', { name })} title={t('edit')}>
                      <Pencil />
                    </Link>
                  </Button>
                )}
                {deleteButton(name, url)}
              </>
            ) : null}
            <Switch
              checked={flow.enabled}
              disabled={busy || !canEdit || (unfinished > 0 && !flow.enabled)}
              aria-label={t('toggle', { name })}
              onCheckedChange={(on) => toggle(url, on)}
            />
          </>,
        )}
      >
        <p className="flex flex-wrap items-center gap-x-2 font-medium">
          <span className="min-w-0 break-words">{name}</span>
          {human && human.start.where !== 'all' ? <Badge variant="secondary">{r(`where.${human.start.where}`)}</Badge> : null}
        </p>
        {unfinished ? (
          <p className="text-warning">{t('unfinished', { count: unfinished })}</p>
        ) : (
          <p className="line-clamp-2 break-words text-muted-foreground">
            {human
              ? t(!human.stops ? 'humanStays' : human.to.id ? 'humanSends' : 'human', { text: said(human.texts[0], human.extras), name: human.to.name || human.to.id })
              : ask
                ? t(ask.to ? 'asksSends' : 'asks', { items: ask.items.map((x) => x.label.trim()).join(c('comma')), name: ask.to?.name || ask.to?.id || '' })
              : `${start.event === 'message' ? text : t('starts', { when: label, detail: text })}${t('then')}${does}${told?.kind === 'notify' ? t('tells', { name: told.to.name || told.to.id }) : ''}`}
          </p>
        )}
      </Row>
    );
  };

  const replyRow = (reply: AutoReply) => {
    const url = `${base}/replies/${encodeURIComponent(reply.id)}`;
    const advanced = reply.kind === 'advanced';
    const name = advanced ? reply.name : reply.words.length ? r('when', { words: list(reply.words) }) : r('whenAny');
    return (
      <Row
        key={reply.id}
        onOpen={canEdit && !advanced && !moved ? () => setDialog({ type: 'edit', reply }) : undefined}
        icon={advanced ? Settings2 : reply.kind === 'ai' ? Sparkles : MessageSquareText}
        actions={actionsOf(
          reply.id,
          name,
          <>
            {advanced ? (
              <Button asChild variant="ghost" size="sm">
                <Link href={`/flow/${reply.eventType}`}>{r('open')}</Link>
              </Button>
            ) : canEdit ? (
              <>
                <Button type="button" variant="ghost" size="icon-sm" aria-label={t('editNamed', { name })} title={t('edit')} onClick={() => setDialog({ type: 'edit', reply })}>
                  <Pencil />
                </Button>
                {deleteButton(name, url)}
              </>
            ) : null}
            <Switch
              checked={reply.enabled}
              disabled={busy || !canEdit || (advanced && !reply.own)}
              aria-label={t('toggle', { name })}
              onCheckedChange={(on) => toggle(url, on)}
            />
          </>,
        )}
      >
        {advanced ? (
          <AdvancedText reply={reply} />
        ) : (
          <>
            <p className="flex flex-wrap items-center gap-x-2 font-medium">
              <span className="min-w-0 break-words">{name}</span>
              {reply.where !== 'all' ? <Badge variant="secondary">{r(`where.${reply.where}`)}</Badge> : null}
            </p>
            <p className="line-clamp-2 break-words text-muted-foreground">
              {reply.kind === 'ai'
                ? r('replyAi', { prompt: reply.prompt || r('noPrompt') })
                : reply.texts.length > 1
                  ? r('replyRandom', { count: reply.texts.length, text: said(reply.texts[0], reply.extras) })
                  : r('replyText', { text: said(reply.texts[0], reply.extras) })}
            </p>
          </>
        )}
      </Row>
    );
  };

  return (
    <Card className="gap-0 p-0">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-3 pt-5">
        <div className="min-w-0">
          <h2 className="text-base font-semibold">{t('title')}</h2>
          <p className="text-sm text-muted-foreground">{t('hint')}</p>
        </div>
        {canEdit ? (
          <Button type="button" variant="outline" size="sm" onClick={() => setDialog({ type: 'pick' })}>
            <Plus aria-hidden />
            {t('add')}
          </Button>
        ) : null}
      </div>

      {empty ? (
        <div className="space-y-2 px-5 pb-5">
        <p className="text-[13px] text-muted-foreground">{t('examples')}</p>
        <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3 3xl:grid-cols-2">
          {templates.slice(0, EXAMPLES).map((template, i) => (
            <li key={template.id} className={i === 3 ? 'max-sm:hidden xl:max-3xl:hidden' : undefined}>
              <TemplateCard template={template} onOpen={open} compact />
            </li>
          ))}
        </ul>
        </div>
      ) : (
        <>
        {items.length > 1 ? (
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-5 pb-2">
            <p className="text-[13px] text-muted-foreground">{t('order')}</p>
            {!canEdit ? null : moved ? (
              <span className="flex gap-2">
                <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setMoved(null)}>
                  {r('cancel')}
                </Button>
                <Button type="button" size="sm" disabled={busy} onClick={() => void saveOrder()}>
                  {t('orderDone')}
                </Button>
              </span>
            ) : (
              <Button type="button" variant="ghost" size="sm" onClick={() => setMoved(items.map((x) => x.id))}>
                <ArrowUpDown aria-hidden /> {t('reorder')}
              </Button>
            )}
          </div>
        ) : null}
        <ul className="space-y-1 px-2 pb-3">
          {items.map((item, i) => (
            <Fragment key={item.id}>
              {item.row()}
              {i === taker && i < items.length - 1 ? <li className="px-3 py-1 text-[13px] text-warning">{t('takenHere', { name: item.name })}</li> : null}
            </Fragment>
          ))}
          {moved ? null : (
            <>
              {replies.filter((reply) => !isMessage(reply)).map(replyRow)}
              {flows.filter(isEvent).map(flowRow)}
            </>
          )}
          {schedules > 0 && !moved ? (
            <Row
              icon={CalendarClock}
              actions={
                <Button asChild variant="ghost" size="sm">
                  <Link href="/schedule">{r('open')}</Link>
                </Button>
              }
            >
              <p className="font-medium">{t('schedules', { count: schedules })}</p>
            </Row>
          ) : null}
        </ul>
        </>
      )}

      <Overlay
        isOpen={dialog !== null}
        onClose={() => setDialog(null)}
        title={dialog ? t(dialog.type === 'add' && dialog.initial?.human === 'stop' ? 'dialog.addHuman' : dialog.type === 'add' && dialog.initial?.asks ? 'dialog.addAsk' : dialog.type === 'editHuman' && !asHumanRule(dialog.flow.graph)?.stops ? 'dialog.edit' : `dialog.${dialog.type}`) : ''}
        className={dialog?.type === 'pick' ? 'sm:max-w-4xl 2xl:max-w-6xl' : undefined}
      >
        {dialog?.type === 'pick' ? (
          <div className="space-y-5">
            <button
              type="button"
              className="flex w-full items-center gap-3 rounded-xl border border-primary-line bg-primary-soft p-4 text-left focus-visible:outline-2 focus-visible:outline-ring"
              onClick={() => setDialog({ type: 'add' })}
            >
              <MessageSquareText className="size-5 shrink-0 text-brand" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block font-semibold text-brand">{t('simple')}</span>
                <span className="block text-sm text-muted-foreground">{t('simpleHint')}</span>
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            </button>
            <section className="space-y-2">
              <h3 className="text-sm font-semibold">{c('blank')}</h3>
              <EventPicker wide platform={bot.platform} onPick={(event) => router.push(`${flowPage('new')}?use=on-${event}`)} />
            </section>
            {(['answer', 'manage'] as const).map((group) => {
              const items = templates.filter((x) => x.group === group);
              return items.length === 0 ? null : (
                <section key={group} className="space-y-2">
                  <h3 className="text-sm font-semibold">{t(`group.${group}`)}</h3>
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {items.map((template) => (
                      <TemplateCard key={template.id} template={template} onOpen={open} />
                    ))}
                  </div>
                </section>
              );
            })}
            <div className="flex flex-wrap gap-2">
              {canGreet(bot.platform) ? (
                <Button asChild variant="outline">
                  <Link href={`/adapter/${bot.platform}/${bot.id}?tab=settings`}>
                    <Hand aria-hidden />
                    {t('greet')}
                  </Link>
                </Button>
              ) : null}
            </div>
          </div>
        ) : dialog?.type === 'delete' ? (
          <div className="space-y-5">
            <p className="break-words text-sm">{t('deleteConfirm', { name: dialog.name })}</p>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setDialog(null)}>
                {r('cancel')}
              </Button>
              <Button type="button" variant="destructive" disabled={busy} onClick={() => void run(sendJson(dialog.url, 'DELETE', undefined, r('saveFailed')))}>
                {t('delete')}
              </Button>
            </div>
          </div>
        ) : dialog ? (
          <RuleForm
            bot={bot}
            reply={dialog.type === 'edit' ? dialog.reply : undefined}
            human={dialog.type === 'editHuman' ? dialog.flow : undefined}
            initial={dialog.type === 'add' ? dialog.initial : undefined}
            options={options}
            answers={{ replies: usual ? [...replies, usual] : replies, flows }}
            onDone={async () => {
              await onChanged();
              toast.success(t('saved'));
              setDialog(null);
            }}
            onCancel={() => setDialog(null)}
          />
        ) : null}
      </Overlay>
    </Card>
  );
}
