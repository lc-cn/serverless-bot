'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ContextType, type ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { AlarmClock, BellRing, CalendarClock, Copy, ExternalLink, House, MessagesSquare, PanelsTopLeft, Reply, Settings2, TriangleAlert, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Link } from '@/i18n/navigation';
import { PageCrumb } from '@/components/layout/page-crumb';
import { Card } from '@/components/ui/card';
import { LocalTime } from '@/components/ui/local-time';
import { LoadingBlock, StatusBadge } from '@/components/ui/page';
import { SaveBarPlace } from '@/components/ui/save-bar';
import type { FormField } from '@/core/adapter';
import type { BotListItem } from '@/lib/bots/bot-list';
import type { BotUse } from '@/lib/bots/bot-settings';
import type { PublicBot } from '@/lib/bots/bot-secrets';
import type { ChatThread } from '@/lib/chat/threads';
import { getJson } from '@/lib/http/get-json';
import { canAssist } from '@/lib/bots/platform-abilities';
import { CARDS, canManageGroups, hasCard, type Card as GroupCard } from '@/lib/groups/cards';
import { cn } from '@/lib/shared/utils';
import { AssistantTab } from './assistant/assistant-tab';
import { OnlyMeNotice, SelfSwitch } from './assistant/self-switch';
import { AutoReplySwitch } from './auto-reply-switch';
import { STATE_TONE } from './bot-card';
import { AddressNotice, canCheckConnection, ConnectionNotice, useBotConnection, WebhookAddress } from './bot-connection';
import { BotNav, SectionHead, type NavSection } from './bot-nav';
import { BotOverview, type Ability } from './bot-overview';
import { BotSettingsForm, settingsChanged } from './bot-settings-form';
import { ChatMenu } from './chat-menu';
import { ChatPanel } from './chat-panel';
import { ChatRules } from './chat-rules';
import { CopySetup, type CopySource } from './copy-setup';
import { SettingsGroup } from './settings-group';
import { useRefresh } from './use-refresh';
import { DeleteBot } from './delete-bot';
import { DiscordLiveSwitch } from './discord-live';
import { FailureText } from './failure-notice';
import { GroupsTab } from './groups/groups-tab';
import { ReplyEditor } from './reply-editor';
import type { ReplyOptions } from './reply-fields';
import type { BotFlow } from './special-cases';
import { UntoldNotice } from './untold-notice';
import { TeamSettings } from './team-settings';
import { PlatformMark } from './platform-mark';
import { usePlatformText } from './platform-text';
import { WechatAbilities } from './wechat-abilities';
import { useLivePoll } from './use-live-poll';
import { WebChatTab } from './web-chat-tab';

/** 一个机器人里面的所有页面。平台做不到的不列；做得到、还没用上的也列着，点进去就能开 */
const TABS = [
  { key: 'overview', icon: House, group: 'top' },
  { key: 'chat', icon: MessagesSquare, group: 'top' },
  { key: 'reply', icon: Reply, group: 'features' },
  { key: 'groups', icon: Users, group: 'features' },
  { key: 'auto', icon: CalendarClock, group: 'features' },
  /** 只有网页聊天有 */
  { key: 'window', icon: PanelsTopLeft, group: 'features' },
  /** 只有主人看得到 */
  { key: 'assistant', icon: AlarmClock, group: 'features' },
  { key: 'settings', icon: Settings2, group: 'bottom' },
] as const;
type BotTab = (typeof TABS)[number]['key'];
const WAITING_POLL_MS = 8_000;
const keyOf = (thread: Pick<ChatThread, 'type' | 'id'>) => `${thread.type}:${thread.id}`;

export function BotHomeClient({
  bot,
  item,
  platformName: ownName,
  fields,
  token,
  replyOptions,
  flows,
  usual,
  auto,
  mailReady,
  canEdit,
  canEditReplies,
  canDelete,
  canInvite,
  untold,
  others,
  uses,
  isOwner,
  assistantReady,
}: {
  bot: PublicBot;
  /** 状态和近期的数字，和“我的机器人”里的一致 */
  item: BotListItem;
  platformName: string;
  fields: FormField[];
  /** 微信公众号要和地址一起填的 Token，填好以后不再给出 */
  token?: string;
  replyOptions: ReplyOptions;
  flows: BotFlow[];
  /** 平时怎么回答，另外开着几条特定情况 */
  usual: { kind: 'ai' | 'text' | null; special: number };
  /** 自动消息的列表；不是自己的机器人没有 */
  auto: ReactNode;
  mailReady: boolean;
  canEdit: boolean;
  canEditReplies: boolean;
  canDelete: boolean;
  /** 自己的机器人才能请同事 */
  canInvite: boolean;
  /** 没有设置有事时告诉谁 */
  untold: boolean;
  /** 自己的其他机器人，可以从那里带设置过来 */
  others: CopySource[];
  /** 拿来做什么，空的是以前的机器人 */
  uses: BotUse[];
  /** 是自己的机器人，不是以管理员身份看的 */
  isOwner: boolean;
  /** 助手已经连上账号、可以用了 */
  assistantReady: boolean;
}) {
  const t = useTranslations('BotHomeClient');
  const c = useTranslations('BotCard');
  const platformName = usePlatformText().name(bot.platform, ownName);
  const search = useSearchParams();
  const o = useTranslations('BotOverview');
  const g = useTranslations('Groups');
  const managesGroups = canManageGroups(bot.platform);
  /** 主人自己的微信，没有客人，只当助手用 */
  const isClaw = bot.platform === 'wechat_claw';
  /** 在“群管理”里刚开关过的，页面带来的数字还是旧的 */
  const [groupsNow, setGroupsNow] = useState<boolean | null>(null);
  const { does } = item;
  const groupsOn = groupsNow ?? does.groups.length > 0;
  const shows: Partial<Record<BotTab, boolean>> = { window: bot.platform === 'web', groups: managesGroups, chat: !isClaw, reply: !isClaw, auto: isOwner && !isClaw, assistant: isOwner && canAssist(bot.platform) };
  const tabs = TABS.filter((x) => shows[x.key] ?? true);
  const asked = search.get('tab');
  const tab: BotTab = tabs.find((x) => x.key === asked)?.key ?? 'overview';
  /** 只给主人自己用，别人来找它不回答 */
  const onlyMe = does.assistant && !groupsOn && !uses.some((x) => x === 'answer' || x === 'groups');
  /** 打开过的标签留在页面上，切走再回来，没保存的内容还在 */
  const [opened, setOpened] = useState<BotTab[]>([tab]);
  if (!opened.includes(tab)) setOpened([...opened, tab]);
  const refresh = useRefresh();
  /** 带过设置几次：里面的内容都换了，几个标签要重新载入 */
  const [copies, setCopies] = useState(0);
  const [unsaved, setUnsaved] = useState<BotTab[]>([]);
  const copyFrom =
    canEditReplies && others.length > 0 ? (
      <CopySetup
        botId={bot.id}
        sources={others}
        blocked={unsaved.length > 0}
        onCopied={() => {
          setCopies((n) => n + 1);
          refresh();
        }}
      />
    ) : null;
  const isTelegram = bot.platform === 'telegram';
  /** 自动消息点到了才查；查过的留着，再来时先看旧的 */
  const [autoPage, setAutoPage] = useState(auto);
  if (auto && auto !== autoPage) setAutoPage(auto);
  useEffect(() => {
    if (tab === 'auto' && !auto) refresh();
  }, [tab, auto, refresh]);
  const link = useBotConnection(bot.platform, bot.id, canCheckConnection(bot.platform) && bot.enabled);
  const broken = link.connection && !['connected', 'unknown'].includes(link.connection.state);

  /** 当前位置写在网址里：刷新还在这里，浏览器的后退也能回到上一个标签 */
  const go = (next: BotTab, extra: Record<string, string> = {}) => {
    const query = new URLSearchParams({ ...(next === 'overview' ? {} : { tab: next }), ...extra }).toString();
    // 点标签时会来两次，只记一次，后退才不会落空
    if (new URLSearchParams(window.location.search).toString() === query) return;
    window.history.pushState(null, '', query ? `?${query}` : window.location.pathname);
    // 换了一页，从头看起
    if (next !== tab) document.getElementById('main')?.scrollTo({ top: 0 });
  };
  // 这两页里自己存自己的，离开时让概览上的说法跟着变；用浏览器后退离开的也算
  const last = useRef(tab);
  useEffect(() => {
    const from = last.current;
    last.current = tab;
    if (from !== tab && (from === 'groups' || from === 'assistant')) refresh();
  }, [tab, refresh]);
  const queryOf = (key: BotTab) => (key === 'overview' ? '' : `?tab=${key}`);
  const openChat = (key: string | null) => go('chat', key ? { with: key } : {});

  /** 谁在等：停在别的标签上也会更新，新来的提醒一下 */
  const [waiting, setWaiting] = useState(() => item.waiting.map(keyOf));
  const known = useRef(new Set(item.waiting.filter((x) => x.waiting !== 'new').map(keyOf)));
  const onThreads = (threads: ChatThread[]) => {
    const now = threads.filter((x) => x.waiting);
    // 只是没人回的不弹出来：平时选了“不回复”的，每句话都会这样
    const fresh = now.find((x) => x.waiting !== 'new' && !known.current.has(keyOf(x)));
    known.current = new Set(now.filter((x) => x.waiting !== 'new').map(keyOf));
    setWaiting(now.map(keyOf));
    if (!fresh || tab === 'chat') return;
    const say = c(fresh.waiting === 'human' || fresh.waiting === 'upset' ? 'wantsYou' : 'needsReply', { name: fresh.name });
    toast.info(say, { duration: 10_000, description: fresh.asked, action: { label: t('openChat'), onClick: () => openChat(keyOf(fresh)) } });
  };
  const latestThreads = useRef(onThreads);
  latestThreads.current = onThreads;
  const poll = useCallback(async () => {
    const data = await getJson<{ threads: ChatThread[] }>(`/api/chat/threads?bot_id=${encodeURIComponent(bot.id)}`, '').catch(() => null);
    if (data) latestThreads.current(data.threads);
  }, [bot.id]);
  // 打开过会话页以后由它来更新
  useLivePoll(bot.id, poll, { ms: WAITING_POLL_MS, gapMs: 3_000, off: opened.includes('chat') });
  // 用浏览器的后退回到这里时，页面带来的可能是离开前的数字
  useEffect(() => void poll(), [poll]);

  const { failure } = item;
  // 刚问过平台，已经接通了
  const state = item.state === 'address' && link.connection?.state === 'connected' ? item.ready : item.state;
  const stopped = state === 'off' || state === 'plan';
  const chatWith = tab === 'chat' ? search.get('with') : null;
  /** 手机上打开一个会话时，上面的内容先收起来 */
  const aside = chatWith ? 'max-pad:hidden' : undefined;
  const username = isTelegram ? link.connection?.username : undefined;
  const invite = link.connection?.state === 'connected' ? link.connection.invite : undefined;

  const USE_TAB = { answer: 'reply', groups: 'groups', notices: 'auto', self: 'assistant' } as const;
  const chose = (key: BotTab) => uses.some((x) => USE_TAB[x] === key);
  const abilities: Ability<BotTab>[] = tabs
    .filter((x) => x.group === 'features')
    .map(({ key, icon }) => {
      const look = (on: boolean, text: string) => ({ key, icon, on: on && !stopped, paused: on && stopped, /** 添加时选过，还没设 */ todo: !on && chose(key), text });
      if (key === 'groups') {
        const names = (cards: readonly GroupCard[]) => cards.map((card) => (card === 'cleanup' && does.cleanupTrial ? o('trial', { name: g('cleanup.title') }) : g(`${card}.title`))).join(o('comma'));
        const all = CARDS.filter((card) => hasCard(bot.platform, card));
        const rest = all.filter((card) => !does.groups.includes(card));
        // 整个停下时，清理违规还在继续
        if (stopped && does.groups.includes('cleanup') && !does.cleanupTrial) return { key, icon, on: true, text: o('onlyCleaning') };
        return look(groupsOn, does.groups.length === 0 ? names(all) : rest.length ? o('groupsSome', { on: names(does.groups), off: names(rest) }) : names(does.groups));
      }
      if (key === 'auto') return look(does.auto.on > 0, does.auto.on ? o('autoOn', { count: does.auto.on }) : does.auto.all ? o('autoStopped', { count: does.auto.all }) : o('auto'));
      if (key === 'window') return look(true, o('window'));
      if (key === 'assistant' && does.assistant && !assistantReady) return { key, icon, on: false, todo: true, text: o('assistantWaiting') };
      if (key === 'assistant') return look(does.assistant, o(!does.assistant ? 'assistant' : stopped ? 'assistantPaused' : 'assistantOn'));
      if (onlyMe) return look(false, o('onlyMe'));
      const text = usual.kind ? o(usual.special ? 'replyBoth' : 'replyUsual', { how: o(`how.${usual.kind}`), count: usual.special }) : usual.special ? o('replySpecial', { count: usual.special }) : o(does.reply === 'stopped' ? 'replyStopped' : 'reply');
      return look(does.reply === 'on', text);
    });
  const isOff = (key: BotTab) => abilities.some((x) => x.key === key && !x.on && !x.paused);
  const sections: NavSection<BotTab>[] = tabs.map(({ key, icon, group }) => ({ key, icon, group, off: isOff(key), todo: abilities.some((x) => x.key === key && x.todo), unsaved: unsaved.includes(key) && key !== tab, badge: key === 'chat' ? waiting.length : undefined }));
  const latestUnsaved = useRef(unsaved);
  latestUnsaved.current = unsaved;
  const latestGo = useRef(go);
  latestGo.current = go;
  /** 没保存的修改在哪一页：在别的页也看得到，离开前问的时候能说清 */
  const places = useMemo(
    () =>
      Object.fromEntries(
        TABS.map(({ key }) => [
          key,
          { names: () => TABS.filter((x) => latestUnsaved.current.includes(x.key)).map((x) => t(`tab.${x.key}`)).join(o('comma')), open: () => latestGo.current(key), onDirty: (dirty: boolean) => setUnsaved((old) => (old.includes(key) === dirty ? old : dirty ? [...old, key] : old.filter((x) => x !== key))) },
        ]),
      ) as Record<BotTab, ContextType<typeof SaveBarPlace>>,
    [t, o],
  );
  /** 打开过的页面留着，切走再回来，没保存的内容还在 */
  const section = (key: BotTab, children: ReactNode) =>
    opened.includes(key) && tabs.some((x) => x.key === key) ? (
      <section key={key} hidden={tab !== key} aria-label={t(`tab.${key}`)}>
        <SaveBarPlace.Provider value={places[key]}>{children}</SaveBarPlace.Provider>
      </section>
    ) : null;

  return (
    <div className={cn('grid grid-cols-[minmax(0,1fr)] items-start gap-4 side:grid-cols-[13.5rem_minmax(0,1fr)] short:gap-3', chatWith && 'max-pad:gap-0')}>
      <PageCrumb label={bot.name} />
      <BotNav
        className={aside}
        bot={bot}
        others={others}
        sections={sections}
        active={tab}
        query={queryOf}
        onGo={(key) => go(key)}
        status={<StatusBadge status={broken ? 'danger' : STATE_TONE[state]}>{broken ? t('noMessages') : c(`state.${state}`)}</StatusBadge>}
        detail={
          <>
            {username || invite ? <span className="side:hidden">{platformName}</span> : platformName}
            {username ? (
              <a
                href={`https://t.me/${username}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-brand underline-offset-4 hover:underline"
              >
                @{username}
                <ExternalLink className="size-3" aria-hidden />
              </a>
            ) : null}
            {invite ? (
              <a href={invite} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-brand underline-offset-4 hover:underline">
                {t('addToServer')}
                <ExternalLink className="size-3" aria-hidden />
              </a>
            ) : null}
          </>
        }
        control={canEdit && (state === 'on' || state === 'off') ? <AutoReplySwitch bot={bot} on={state === 'on'} waiting={waiting.length} /> : null}
      />

      <div className="min-w-0 side:[--chat-above:6.75rem]">
      <div className={cn('mb-4 space-y-4 empty:hidden', aside)}>
        {isClaw && state === 'address' && tab !== 'assistant' ? (
          <Card className="flex flex-row flex-wrap items-center gap-x-4 gap-y-3 p-4 text-sm" role="status">
            <TriangleAlert className="size-5 shrink-0 text-warning" aria-hidden />
            <p className="min-w-0 flex-1 basis-56">{t('clawLost')}</p>
            <Button type="button" size="sm" onClick={() => go('assistant')}>
              {t('clawScan')}
            </Button>
          </Card>
        ) : isClaw ? null : state === 'address' && (!link.connection || link.connection.state === 'unknown') ? (
          <AddressNotice platform={bot.platform} platformName={platformName} botId={bot.id} token={token} />
        ) : (
          <ConnectionNotice {...link} platformName={platformName} canEdit={canEdit} />
        )}
      {state === 'plan' ? (
        <Card className="flex flex-row flex-wrap items-center gap-x-4 gap-y-3 p-4 text-sm" role="status">
          <TriangleAlert className="size-5 shrink-0 text-warning" aria-hidden />
          <p className="min-w-0 flex-1 basis-56">{c('todo.plan')}</p>
          {canInvite ? (
            <Button asChild size="sm">
              <Link href="/billing">{c('fix.plan')}</Link>
            </Button>
          ) : null}
        </Card>
      ) : null}
      </div>

        {section(
          'overview',
          <BotOverview bot={bot} abilities={abilities} query={queryOf} onGo={(key) => go(key)} active={tab === 'overview'} waiting={waiting} quiet={item.quiet} show={asked === 'log' || search.get('show') ? (search.get('show') === 'failed' ? 'failed' : 'all') : null} onOpenChat={openChat}>
      {bot.platform === 'discord' && !bot.live && !stopped && state !== 'address' ? (
        <Card className="flex flex-row flex-wrap items-center gap-x-4 gap-y-3 p-4 text-sm" role="status">
          <TriangleAlert className="size-5 shrink-0 text-warning" aria-hidden />
          <p className="min-w-0 flex-1 basis-56">{t('notListening')}</p>
          <Button type="button" size="sm" variant="outline" onClick={() => go('settings')}>
            {t('goSettings')}
          </Button>
        </Card>
      ) : null}
      {untold && (does.reply === 'on' || groupsOn) && !onlyMe && !stopped ? (
        <Card className="flex flex-row flex-wrap items-center gap-x-4 gap-y-3 p-4 text-sm" role="status">
          <BellRing className="size-5 shrink-0 text-warning" aria-hidden />
          <div className="min-w-0 flex-1 basis-56">
            <h2 className="font-semibold">{t('untoldTitle')}</h2>
            <p className="text-muted-foreground">{t('untoldText')}</p>
          </div>
          <Button type="button" size="sm" onClick={() => go('settings')}>
            {t('untoldGo')}
          </Button>
        </Card>
      ) : null}
      {failure ? (
        <Card className="flex flex-row items-start gap-4 p-4" role="status">
          <TriangleAlert className="size-5 shrink-0 text-destructive" aria-hidden />
          <div className="min-w-0 flex-1 space-y-1">
            <h2 className="text-sm font-semibold">{t('failing')} <LocalTime value={failure.at} /></h2>
            <FailureText error={failure.error} href={`/adapter/${bot.platform}/${bot.id}`} />
          </div>
        </Card>
      ) : null}

          </BotOverview>,
        )}
        {section(
          'chat',
            <ChatPanel
              key={copies}
              platform={bot.platform}
              botId={bot.id}
              botPaused={stopped}
              noReplies={does.reply !== 'on' || onlyMe}
              canSend={canEdit}
              selected={chatWith}
              onSelect={openChat}
              onThreads={onThreads}
              notice={untold ? <UntoldNotice botId={bot.id} onOpen={() => go('settings')} /> : null}
              aside={<ChatRules bot={bot} flows={flows} active={tab === 'chat'} onEdit={canEditReplies ? () => go('reply') : undefined} />}
            />,
        )}
        {section(
          'reply',
          <>
            <SectionHead title={t('tab.reply')} hint={t('hint.reply')} />
            {stopped ? (
              <p className="mb-4 rounded-2xl bg-warning-soft px-4 py-3 text-sm" role="status">
                {t('replyPaused')}
              </p>
            ) : null}
            {onlyMe ? <OnlyMeNotice botId={bot.id} uses={uses} canEdit={canEdit} /> : null}
            <ReplyEditor
              key={copies}
              copy={copyFrom}
              bot={bot}
              flows={flows}
              options={replyOptions}
              canEdit={canEditReplies}
              managesGroups={managesGroups && canEdit}
              more={(bind) => (
                <div className="space-y-4">
                  <BotSettingsForm part="reply" {...bind} bot={bot} canEdit={canEdit} canUseImages={replyOptions.canUseImages} flows={flows} />
                  {/* 换了账号要重新读，不能把原来那个账号的菜单发布过去 */}
                  {canEdit && state !== 'address' ? <ChatMenu key={String(bot.config.appId ?? '')} bot={bot} /> : null}
                </div>
              )}
            />
          </>,
        )}
        {section(
          'groups',
          <>
            <SectionHead title={t('tab.groups')} hint={t('hint.groups')} />
            <GroupsTab
              key={copies}
              bot={bot}
              flows={flows}
              paused={state === 'off'}
              canEdit={canEdit}
              focus={search.get('card')}
              invite={invite}
              onNotify={() => {
                settingsChanged(bot.id);
                refresh();
              }}
              onChanged={setGroupsNow}
            />
          </>,
        )}
        {section('auto', autoPage || <LoadingBlock label={t('tab.auto')} lines={4} />)}
        {section(
          'assistant',
          <>
            <SectionHead title={t('tab.assistant')} hint={t('hint.assistant')} />
            <div className="space-y-4">
              <AssistantTab key={String(does.assistant)} lost={isClaw && state === 'address'} bot={bot} platformName={isClaw ? t('wechat') : platformName} username={username} on={does.assistant} active={tab === 'assistant'} canEdit={canEdit} />
              {isClaw ? null : <SelfSwitch botId={bot.id} uses={uses} onlyMe={onlyMe} canEdit={canEdit} />}
            </div>
          </>,
        )}
        {section(
          'window',
          <div className="space-y-4">
            {does.reply !== 'on' && canEditReplies ? (
              <Card className="flex flex-row flex-wrap items-center gap-x-4 gap-y-3 p-4 text-sm" role="status">
                <Reply className="size-5 shrink-0 text-brand" aria-hidden />
                <div className="min-w-0 flex-1 basis-56">
                  <h2 className="font-semibold">{t('answerFirst')}</h2>
                  <p className="text-muted-foreground">{t('answerFirstText')}</p>
                </div>
                <Button type="button" size="sm" onClick={() => go('reply')}>
                  {t('answerFirstGo')}
                </Button>
              </Card>
            ) : null}
            <WebChatTab bot={bot} canEdit={canEdit} canUseImages={replyOptions.canUseImages} />
          </div>,
        )}
        {section(
          'settings',
          <>
            <SectionHead title={t('tab.settings')} hint={t('hint.settings')} />
            <div className="space-y-4">
              <BotSettingsForm part="settings" extra={bot.platform === 'discord' ? <DiscordLiveSwitch link={link} enabled={bot.enabled} canEdit={canEdit} /> : null} key={copies} bot={bot} fields={fields} canEdit={canEdit} mailReady={mailReady} business={link.connection?.business} allowAccount={link.busy ? undefined : (account, allowed) => link.load('PATCH', { account, allowed })}>
                {isTelegram || bot.platform === 'web' || bot.noAddress || state === 'address' ? null : <WebhookAddress platform={bot.platform} botId={bot.id} />}
              </BotSettingsForm>
              <div className="grid items-start gap-4 empty:hidden xl:grid-cols-2">
                {canEdit && canInvite && state !== 'address' ? <TeamSettings botId={bot.id} /> : null}
                {canEdit && copyFrom && state !== 'address' ? (
                  <SettingsGroup icon={Copy} title={t('copyTitle')} hint={t('copyHint')}>
                    <div>{copyFrom}</div>
                  </SettingsGroup>
                ) : null}
                {canEdit && bot.platform === 'wechat_mp' && state !== 'address' ? <WechatAbilities key={String(bot.config.appId ?? '')} botId={bot.id} /> : null}
              </div>
              {canDelete ? <DeleteBot bot={bot} /> : null}
            </div>
          </>,
        )}
      </div>
    </div>
  );
}
