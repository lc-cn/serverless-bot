'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { BellRing, Pause, Trash2, Users } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { hookWay } from '@/components/bot/hook-field';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Overlay } from '@/components/ui/overlay';
import { EmptyState, ErrorAlert, LoadingBlock } from '@/components/ui/page';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { hasCard, needsOf, type Card as CardName, type GroupSettings } from '@/lib/groups/cards';
import { ownFlows } from '@/lib/groups/own-flows';
import type { GroupsOverview } from '@/lib/groups/overview';
import { getJson, reason } from '@/lib/http/get-json';
import { sendJson } from '@/lib/http/send-json';
import type { BotFlow } from '../special-cases';
import { useRefresh } from '../use-refresh';
import { CleanupCard } from './cleanup-card';
import { useCommunityName } from './community-name';
import { DeleteData } from './delete-data';
import type { GroupCardProps } from './group-card';
import { NotifyStep } from './notify-step';
import { SummaryCard } from './summary-card';
import { WelcomeCard } from './welcome-card';

/** 选择框的值不能是空的 */
const ALL = 'all';
/** 权限这么久没查过，打开页面时在后台查一遍：机器人可能已经被移出去了 */
const STALE_MS = 10 * 60_000;

type Saving = { card: CardName; patch: Record<string, unknown> | null; resolve: (done: boolean) => void };
type Step = { type: 'notify'; then?: Saving } | { type: 'flow'; flow: BotFlow; then: Saving } | { type: 'data'; community: { id: string; name: string } } | null;

/** 群管理：三张卡片、给哪些群用、有事通知哪里 */
export function GroupsTab({
  bot,
  flows,
  paused,
  canEdit,
  focus,
  invite,
  onNotify,
  onChanged,
}: {
  bot: { id: string; platform: string };
  flows: BotFlow[];
  /** 页头的“自动回复”关着 */
  paused: boolean;
  canEdit: boolean;
  /** 网址里写了要看哪张卡片 */
  focus: string | null;
  /** Discord 重新授权的网址 */
  invite?: string;
  /** 改了有事通知哪里，设置那边也要跟着变 */
  onNotify: () => void;
  /** 有没有卡片开着，决定这个标签要不要一直在 */
  onChanged: (anyOn: boolean) => void;
}) {
  const t = useTranslations('Groups');
  const nameOf = useCommunityName(bot.platform);
  const refresh = useRefresh();
  const [data, setData] = useState<GroupsOverview | null>(null);
  const [error, setError] = useState('');
  const [picked, setScope] = useState('');
  const [busy, setBusy] = useState<CardName | null>(null);
  const [step, setStep] = useState<Step>(null);
  /** 刚停用的流程：页面上的 flows 要等刷新才变 */
  const stopped = useRef<string[]>([]);
  const base = `/api/bots/${encodeURIComponent(bot.id)}`;
  const changed = useRef(onChanged);
  changed.current = onChanged;
  /** 页面上的内容换过几次 */
  const shown = useRef(0);
  const show = useCallback((next: GroupsOverview) => {
    shown.current += 1;
    setData(next);
    setError('');
    changed.current([next.shared, ...next.own.map((x) => x.settings)].some((s) => Object.values(s).some((c) => c.enabled)));
  }, []);

  const load = useCallback(async () => {
    try {
      show(await getJson<GroupsOverview>(`${base}/groups`, t('loadFailed')));
    } catch (e) {
      setError(reason(e, t('loadFailed')));
    }
    // 页面刷新时 t 会变，不用再读一遍
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, show]);
  useEffect(() => void load(), [load]);

  const checked = useRef(false);
  useEffect(() => {
    if (!data || !canEdit || checked.current) return;
    checked.current = true;
    const on = [data.shared, ...data.own.map((x) => x.settings)].some((s) => Object.values(s).some((c) => c.enabled));
    if (!on || !data.communities.some((c) => Date.now() - (c.accessAt ?? 0) > STALE_MS)) return;
    const before = shown.current;
    // 查的时候主人改了设置，就不用这份旧的了；没查成也不打扰
    fetch(`${base}/groups/access`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      .then(async (res) => {
        const next = res.ok && (await res.json());
        if (next && shown.current === before) show(next);
      })
      .catch(() => undefined);
  }, [data, canEdit, base, show]);

  if (!data) return error ? <ErrorAlert error={error} /> : <LoadingBlock label={t('loading')} lines={6} />;

  const { communities, shared, own, notify } = data;
  /** 选着的群已经不在了，就回到共用的一套 */
  const scope = communities.some((c) => c.id === picked) ? picked : '';
  const hasNotify = Boolean(notify.notifyTo || notify.notifyUrl || notify.auto);
  const mine = own.find((x) => x.communityId === scope);
  const settings = mine?.settings ?? shared;
  const current = communities.find((c) => c.id === scope);
  const inScope = scope ? communities.filter((c) => c.id === scope) : communities;
  const did = data.week.filter((x) => inScope.some((c) => c.id === x.communityId)).reduce((sum, x) => ({ deleted: sum.deleted + x.deleted, muted: sum.muted + x.muted, joined: sum.joined + x.joined, failed: sum.failed + x.failed, trial: sum.trial + x.trial }), { deleted: 0, muted: 0, joined: 0, failed: 0, trial: 0 });
  const handled = did.deleted + did.muted + did.failed + did.trial;
  const settingsOf = (id: string) => own.find((x) => x.communityId === id)?.settings ?? shared;

  const recheck = async () => {
    const next = await sendJson<GroupsOverview>(`${base}/groups/access`, 'POST', scope ? { communityId: scope } : {}, t('checkFailed'));
    if (next) show(next);
  };

  /** 打开一张卡片前，先把通知和自己搭的流程办好；中途关掉就不打开 */
  const proceed = async (saving: Saving, ready: { notify?: boolean } = {}): Promise<void> => {
    const { card, patch, resolve } = saving;
    const turnsOn = patch ? patch.enabled === true : shared[card].enabled;
    if (turnsOn && !hasNotify && !ready.notify) return setStep({ type: 'notify', then: saving });
    const flow = turnsOn && card === 'cleanup' ? ownFlows(flows, card).find((f) => !stopped.current.includes(f.id)) : undefined;
    if (flow) return setStep({ type: 'flow', flow, then: saving });
    setStep(null);
    setBusy(card);
    const next = await sendJson<GroupsOverview>(`${base}/groups/settings`, 'PUT', { communityId: scope, card, patch }, t('saveFailed'));
    if (next) show(next);
    resolve(Boolean(next));
    if (next && turnsOn && next.communities.length) await recheck();
    setBusy(null);
  };
  const save = (card: CardName, patch: Record<string, unknown> | null) => new Promise<boolean>((resolve) => void proceed({ card, patch, resolve }));
  const cancel = () => {
    if (step && 'then' in step) step.then?.resolve(false);
    setStep(null);
  };
  const stopFlow = async ({ flow, then }: Extract<Step, { type: 'flow' }>) => {
    setBusy(then.card);
    const done = await sendJson(`${base}/canvases/${flow.id}`, 'PATCH', { enabled: false }, t('saveFailed'));
    setBusy(null);
    if (!done) return;
    refresh();
    stopped.current.push(flow.id);
    await proceed(then, { notify: true });
  };

  const propsOf = <C extends CardName>(card: C): GroupCardProps<C> => ({
    bot,
    scope,
    settings: settings[card] as GroupSettings[C],
    changed: mine?.changed[card] ?? [],
    // 共用的一套里，单独关掉了这张卡片的群不用管它缺什么
    communities: inScope.filter((c) => settingsOf(c.id)[card].enabled).map((c) => ({ ...c, needs: needsOf(bot.platform, card, settingsOf(c.id)) })),
    notify,
    canEdit,
    busy: busy === card,
    focused: focus === card,
    save: (patch) => save(card, patch as Record<string, unknown>),
    reset: () => save(card, null),
    recheck,
    reload: load,
    settingsIn: (id) => settingsOf(id)[card] as GroupSettings[C],
    invite,
  });
  /** 打开清理以后才启用的撤回流程：试运行时它会真的动手 */
  const alsoCleaning = [shared, ...own.map((x) => x.settings)].some((s) => s.cleanup.enabled) ? ownFlows(flows, 'cleanup').filter((f) => !stopped.current.includes(f.id)) : [];
  const yielding = settings.welcome.enabled ? ownFlows(flows, 'welcome') : [];

  return (
    <div className="space-y-4">
      {error ? <ErrorAlert error={error} /> : null}
      {paused && [shared, ...own.map((x) => x.settings)].some((s) => s.cleanup.enabled) ? (
        <p className="flex items-start gap-2 rounded-lg bg-warning-soft px-3 py-2 text-sm" role="status">
          <Pause className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
          {t('stillCleaning')}
        </p>
      ) : null}

      {alsoCleaning.length ? <p className="rounded-lg bg-warning-soft px-3 py-2 text-sm" role="status">{t('alsoCleaning', { name: alsoCleaning[0].name })}</p> : null}

      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        {communities.length > 0 ? (
          <div className="flex min-w-0 max-w-full items-center gap-2 text-sm">
            <span className="shrink-0 text-muted-foreground" id="groups-scope">
              {t('scope')}
            </span>
            <Select value={scope || ALL} onValueChange={(x) => setScope(x === ALL ? '' : x)}>
              <SelectTrigger className="w-60 min-w-0 max-w-full" aria-labelledby="groups-scope">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>{t('all')}</SelectItem>
                {communities.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {own.some((x) => x.communityId === c.id) ? t('namedChanged', { name: nameOf(c) }) : nameOf(c)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <BellRing className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 break-words">{hasNotify ? t('notify.now', { to: notify.notifyTo ? notify.notifyTo.name || notify.notifyTo.id : notify.notifyUrl ? t(hookWay(notify.notifyUrl) === 'wechat' ? 'notify.wechat' : 'notify.hook') : notify.auto! }) : t('notify.none')}</span>
          {canEdit ? (
            <button type="button" className="font-medium text-brand underline underline-offset-4" onClick={() => setStep({ type: 'notify' })}>
              {t(hasNotify ? 'notify.change' : 'notify.set')}
            </button>
          ) : null}
        </p>
      </div>
      {communities.length > 0 && Object.values(settings).some((c) => c.enabled) ? (
        <p className="text-sm text-muted-foreground" role="status">
          {handled + did.joined > 0 ? t('week.did', did) : t('week.none')}
          {handled > 0 && settings.cleanup.enabled ? (
            <>
              {' '}
              <button type="button" className="font-medium text-brand underline underline-offset-4" onClick={() => document.getElementById('cleanup-log')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
                {t('week.log')}
              </button>
            </>
          ) : null}
        </p>
      ) : null}
      {current ? <p className="text-sm text-muted-foreground">{t('onlyHere', { name: nameOf(current) })}</p> : null}

      {communities.length === 0 ? (
        <EmptyState icon={Users} title={t('empty.title')} description={t(`empty.${bot.platform as 'qq'}`)} action={{ label: t('empty.refresh'), onSelect: () => void load() }} />
      ) : null}

      <div className="grid items-start gap-4 xl:grid-cols-2 3xl:grid-cols-3">
        {hasCard(bot.platform, 'cleanup') ? <CleanupCard key={`cleanup${scope}`} {...propsOf('cleanup')} /> : null}
        {hasCard(bot.platform, 'welcome') ? <WelcomeCard key={`welcome${scope}`} {...propsOf('welcome')} /> : null}
        {hasCard(bot.platform, 'summary') ? <SummaryCard key={`summary${scope}`} {...propsOf('summary')} /> : null}
      </div>
      {yielding.length ? <p className="text-sm text-muted-foreground">{t('yielding', { name: yielding[0].name })}</p> : null}
      {bot.platform === 'qq' ? <p className="text-sm text-muted-foreground">{t('noQqSummary')}</p> : null}

      {communities.length > 0 ? (
        <Card className="gap-3 p-5">
          <h2 className="text-base font-semibold">{t('where', { count: communities.length })}</h2>
          <ul className="max-h-96 space-y-1 overflow-y-auto">
            {communities.map((c) => (
              <li key={c.id} className="flex items-center gap-2 text-sm">
                <span className="min-w-0 truncate py-1.5">{nameOf(c)}</span>
                {own.some((x) => x.communityId === c.id) ? <Badge variant="secondary">{t('changed')}</Badge> : null}
                {canEdit ? (
                  <Button type="button" variant="ghost" size="icon-sm" className="ml-auto" title={t('data.open')} aria-label={t('data.openNamed', { name: nameOf(c) })} onClick={() => setStep({ type: 'data', community: { id: c.id, name: nameOf(c) } })}>
                    <Trash2 />
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      {step?.type === 'notify' ? (
        <NotifyStep
          bot={bot}
          value={notify}
          first={Boolean(step.then)}
          onClose={cancel}
          onDone={(next) => {
            shown.current += 1;
            setData({ ...data, notify: next });
            onNotify();
            if (step.then) void proceed(step.then, { notify: true });
            else setStep(null);
          }}
        />
      ) : null}
      {step?.type === 'flow' ? (
        <Overlay isOpen onClose={cancel} title={t('flow.title')}>
          <div className="space-y-5">
            <p className="break-words text-sm">{t('flow.text', { name: step.flow.name })}</p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" disabled={busy !== null} onClick={cancel}>
                {t('flow.keep')}
              </Button>
              <Button type="button" disabled={busy !== null} onClick={() => void stopFlow(step)}>
                {t('flow.stop')}
              </Button>
            </div>
          </div>
        </Overlay>
      ) : null}
      {step?.type === 'data' ? (
        <DeleteData
          botId={bot.id}
          community={step.community}
          onClose={cancel}
          onDone={() => {
            setStep(null);
            void load();
          }}
        />
      ) : null}
    </div>
  );
}
