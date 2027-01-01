'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Ban, CalendarClock, FlaskConical, MessageSquareText, Sparkles, Workflow } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorAlert, LoadingBlock } from '@/components/ui/page';
import { SaveBar } from '@/components/ui/save-bar';
import { Link } from '@/i18n/navigation';
import type { AutoReply } from '@/lib/bots/auto-reply';
import { answersButton } from '@/lib/bots/button-answers';
import { takesAll } from '@/lib/canvas/graph';
import { errorText } from '@/lib/http/api-wire-error';
import { sendJson } from '@/lib/http/send-json';
import { cn } from '@/lib/shared/utils';
import { Knowledge } from './knowledge';
import { draftContent, isLocked, ReplyFields, toDraft, type ReplyDraft, type ReplyKind, type ReplyOptions, type SimpleReply } from './reply-fields';
import { SpecialCases, type BotFlow } from './special-cases';
import { TryChat } from './try-chat';
import { useRefresh } from './use-refresh';

/** none：平时不回复，只按规则 */
type Mode = ReplyKind | 'none';
/** mode 为 null：还没选过 */
type Edited = { mode: Mode | null; draft: ReplyDraft };

const MODES = [
  { value: 'ai', icon: Sparkles },
  { value: 'text', icon: MessageSquareText },
  { value: 'none', icon: Ban },
] as const;

const isMain = (r: AutoReply): r is SimpleReply => r.kind !== 'advanced' && r.words.length === 0 && r.where === 'all';

/** 平时怎么回答，遇到特定情况怎么做，右边可以马上试 */
export function ReplyEditor({
  bot,
  flows,
  schedules,
  options,
  canEdit,
  copy,
  managesGroups = false,
}: {
  bot: { id: string; platform: string; live?: boolean };
  flows: BotFlow[];
  schedules: number;
  options: ReplyOptions;
  canEdit: boolean;
  /** 从别的机器人带设置过来的按钮，什么都还没设时显示 */
  copy?: ReactNode;
  /** 有“群管理”标签，欢迎新人这些在那边做 */
  managesGroups?: boolean;
}) {
  const t = useTranslations('ReplyEditor');
  const f = useTranslations('ReplyFields');
  const auto = useTranslations('AutoMessages');
  const refresh = useRefresh();
  const base = `/api/bots/${encodeURIComponent(bot.id)}/replies`;
  const [order, setOrder] = useState<string[]>([]);
  const [replies, setReplies] = useState<AutoReply[] | null>(null);
  const [edited, setEdited] = useState<Edited | null>(null);
  /** 和服务器上一致的内容 */
  const [saved, setSaved] = useState<Edited | null>(null);
  const [error, setError] = useState('');
  const loaded = useRef(false);
  const [saving, setSaving] = useState(false);
  /** 手机上打开了“试一试” */
  const [trying, setTrying] = useState(false);

  /** 停用的那条留着原来的内容，切回去时接着用 */
  const mains = (list: AutoReply[]) => list.filter(isMain).sort((a, b) => Number(b.enabled) - Number(a.enabled));
  const mainOf = (list: AutoReply[], kind: Mode | null) => mains(list).find((r) => r.kind === kind);

  const fetchReplies = useCallback(async (): Promise<AutoReply[] | null> => {
    const res = await fetch(base, { cache: 'no-store' }).catch(() => null);
    const data = await res?.json().catch(() => null);
    if (!res?.ok) {
      const message = errorText(data, t('loadFailed'));
      // 已经载入过时只提示，不能把正在写的内容换掉
      if (loaded.current) toast.error(message);
      else setError(message);
      return null;
    }
    loaded.current = true;
    setError('');
    setReplies(data.replies);
    setOrder(data.order);
    return data.replies;
  }, [base, t]);

  /** 从服务器重新载入，放弃没保存的修改 */
  const reload = async () => {
    const list = await fetchReplies();
    if (!list) return;
    const draft = toDraft(mains(list), options, f('defaultPrompt'));
    const active = mains(list).find((r) => r.enabled);
    const current: Edited = { mode: active?.kind ?? (list.length > 0 || flows.length > 0 || !canEdit ? 'none' : null), draft };
    setSaved(current);
    setEdited(current);
  };

  useEffect(() => {
    void reload();
    // 只在打开页面时载入一次，之后由保存触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base]);

  const mode = edited?.mode ?? null;
  const main = replies ? mainOf(replies, mode) : undefined;
  const locked = isLocked(main, options);
  const dirty = Boolean(
    canEdit &&
      edited &&
      saved &&
      ((edited.mode ?? 'none') !== (saved.mode ?? 'none') ||
        (mode === 'text' && JSON.stringify([edited.draft.texts, edited.draft.extras]) !== JSON.stringify([saved.draft.texts, saved.draft.extras])) ||
        (mode === 'ai' &&
          !locked &&
          (edited.draft.prompt !== saved.draft.prompt || JSON.stringify(edited.draft.model) !== JSON.stringify(saved.draft.model)))),
  );

  const save = async (): Promise<boolean> => {
    if (!dirty || !edited || !replies) return true;
    const content = mode === null || mode === 'none' || locked ? {} : draftContent(mode, edited.draft, options.vendors);
    if (typeof content === 'string') {
      toast.error(f(content));
      return false;
    }
    setSaving(true);
    const url = (id: string) => `${base}/${encodeURIComponent(id)}`;
    // 同时只能有一条回复所有消息，先停掉原来的
    const others = mains(replies).filter((r) => r.enabled && r.id !== main?.id);
    const stopped: SimpleReply[] = [];
    let ok = true;
    for (const other of others) {
      ok = Boolean(await sendJson(url(other.id), 'PATCH', { enabled: false }, t('saveFailed')));
      if (!ok) break;
      stopped.push(other);
    }
    if (ok && mode && mode !== 'none') {
      ok = Boolean(
        main
          ? await sendJson(url(main.id), 'PATCH', { enabled: true, ...content }, t('saveFailed'))
          : await sendJson(base, 'POST', { reply: { kind: mode, ...content } }, t('saveFailed')),
      );
    }
    if (ok) {
      toast.success(t('saved'));
      await reload();
      // 可能新添加了模型，也要更新机器人的状态
      refresh();
    } else {
      for (const other of stopped) await sendJson(url(other.id), 'PATCH', { enabled: true }, t('saveFailed'));
    }
    setSaving(false);
    return ok;
  };

  if (error) return <ErrorAlert error={error} onRetry={() => void reload()} />;
  if (!edited || !replies) {
    return (
      <Card className="p-5">
        <LoadingBlock label={t('loading')} lines={5} />
      </Card>
    );
  }

  // 停用的“回复所有消息”是切换方式时留下的，不当成规则列出来
  const rules = replies.filter((r) => !isMain(r));
  // 不挑内容的流程会先处理所有消息，平时的回答就轮不到了
  const taking = flows.find((flow) => flow.enabled && takesAll(flow.graph));
  const nothing = !rules.some((r) => r.enabled) && !flows.some((flow) => flow.enabled);
  /** 试一试里说明是哪一条在回答 */
  const nameOf = (id: string) =>
    flows.find((f) => f.id === id)?.name ??
    (replies.some((r) => r.id === id && isMain(r)) ? t('title') : replies.find((r) => r.id === id && r.kind !== 'advanced') ? t('special') : null);

  const usual = (
    <div className="space-y-5">
      <div role="radiogroup" aria-label={t('title')} className="grid gap-2 sm:grid-cols-3">
        {MODES.map(({ value, icon: Icon }) => {
          const on = mode === value;
          return (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={!canEdit || (value === 'ai' && !options.canUseAi && !mainOf(replies, 'ai'))}
              className={cn(
                'flex items-start gap-3 rounded-xl border border-border p-3.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60 sm:flex-col sm:gap-2',
                on ? 'border-primary-line bg-primary-soft' : 'enabled:hover:bg-muted',
              )}
              onClick={() => {
                setEdited({ ...edited, mode: value });
                // 选好就能接着写
                if (value !== 'none' && !on) setTimeout(() => document.getElementById(value === 'text' ? 'main-text-0' : 'main-prompt')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 50);
              }}
            >
              <Icon className={cn('size-5 shrink-0 max-sm:mt-0.5', on ? 'text-brand' : 'text-muted-foreground')} aria-hidden />
              <span className="min-w-0">
                <span className={cn('block font-semibold', on && 'text-brand')}>{t(`mode.${value}`)}</span>
                <span className="block text-[13px] text-muted-foreground">{t(`modeHint.${value}`)}</span>
              </span>
            </button>
          );
        })}
      </div>
      {mode === null || mode === 'none' ? null : (
        <ReplyFields
          id="main"
          bot={bot}
          kind={mode}
          draft={edited.draft}
          onChange={(draft) => setEdited({ ...edited, draft })}
          options={options}
          reply={main}
          unanswered={(text) => !answersButton(text, { replies: rules, flows })}
          disabled={!canEdit}
        />
      )}
      {mode === 'none' && nothing ? <p className="rounded-xl bg-warning-soft px-4 py-3 text-sm text-warning">{t('nothing')}</p> : null}
      {mode === 'ai' ? (
        <div className="border-t border-border pt-5">
          <Knowledge botId={bot.id} canEdit={canEdit} />
        </div>
      ) : null}
    </div>
  );

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem] xl:grid-cols-[minmax(0,1fr)_25rem]">
      <div className="grid min-w-0 items-start gap-4 3xl:grid-cols-2">
        {copy && saved?.mode === null ? (
          <Card className="flex-row flex-wrap items-center gap-x-4 gap-y-3 p-4 3xl:col-span-2">
            <p className="min-w-0 flex-1 basis-56 text-sm">{t('copyHint')}</p>
            {copy}
          </Card>
        ) : null}
        <Card id="usual-reply" className="scroll-mt-4 gap-4 p-5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-base font-semibold">{t('title')}</h2>
              <p className="text-sm text-muted-foreground">{t('hint')}</p>
            </div>
            <Button type="button" variant="outline" className="shrink-0 lg:hidden" onClick={() => setTrying(true)}>
              <FlaskConical aria-hidden />
              {t('try')}
            </Button>
          </div>
          {taking ? (
            <>
              <div className="flex flex-wrap items-center gap-3 rounded-xl bg-muted px-4 py-3 text-sm">
                <Workflow className="size-4 shrink-0 text-brand" aria-hidden />
                <p className="min-w-0 flex-1 basis-52 break-words">{t('takenOver', { name: taking.name })}</p>
                <Button asChild variant="outline" size="sm">
                  <Link href={`/adapter/${bot.platform}/${bot.id}/flow/${taking.id}`}>{t('openFlow')}</Link>
                </Button>
              </div>
              <details className="group">
                <summary className="w-fit cursor-pointer text-sm text-muted-foreground">{t('usualUnused')}</summary>
                <div className="pt-4">{usual}</div>
              </details>
            </>
          ) : (
            usual
          )}
          {bot.platform === 'discord' ? (
            <p className="text-sm text-muted-foreground">
              {t.rich(bot.live ? 'discordLiveHint' : 'discordHint', {
                link: (chunks) => (
                  <Link href="/discord/commands" className="text-brand underline underline-offset-4">
                    {chunks}
                  </Link>
                ),
              })}
            </p>
          ) : null}
        </Card>

        <SpecialCases
          bot={bot}
          replies={rules}
          usual={mode === 'ai' ? main : undefined}
          flows={flows}
          order={order}
          options={options}
          canEdit={canEdit}
          managesGroups={managesGroups}
          onChanged={async () => {
            await fetchReplies();
            refresh();
          }}
        />

        {schedules > 0 || canEdit ? (
          <Card className="flex-row flex-wrap items-center gap-x-4 gap-y-3 p-5 3xl:col-span-2">
            <CalendarClock className="size-5 shrink-0 text-brand" aria-hidden />
            <div className="min-w-0 flex-1 basis-56">
              <h2 className="text-base font-semibold">
                {auto('title')}
                {schedules > 0 ? <span className="ml-2 text-sm font-normal text-muted-foreground">{auto('count', { count: schedules })}</span> : null}
              </h2>
              <p className="text-sm text-muted-foreground">{auto('hint')}</p>
            </div>
            <Button asChild variant="outline" size="sm">
              <Link href={`${schedules > 0 ? '/schedule' : '/schedule/new'}?bot=${encodeURIComponent(bot.id)}`}>{auto(schedules > 0 ? 'open' : 'add')}</Link>
            </Button>
          </Card>
        ) : null}

        <SaveBar className="3xl:col-span-2" dirty={dirty} busy={saving} onSave={() => void save()} onDiscard={() => setEdited(saved)} />
      </div>
      <TryChat bot={bot} dirty={dirty} onSave={save} nameOf={nameOf} ready={mode !== null || rules.length > 0} open={trying} setOpen={setTrying} />
    </div>
  );
}
