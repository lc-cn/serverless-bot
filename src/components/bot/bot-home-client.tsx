'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { BellRing, Copy, ExternalLink, History, MessagesSquare, PanelsTopLeft, Reply, Settings2, TriangleAlert, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Link } from '@/i18n/navigation';
import { PageCrumb } from '@/components/layout/page-crumb';
import { Card } from '@/components/ui/card';
import { LocalTime } from '@/components/ui/local-time';
import { StatusBadge } from '@/components/ui/page';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { FormField } from '@/core/adapter';
import type { BotListItem } from '@/lib/bots/bot-list';
import type { BotUse } from '@/lib/bots/bot-settings';
import type { PublicBot } from '@/lib/bots/bot-secrets';
import type { ChatThread } from '@/lib/chat/threads';
import { getJson } from '@/lib/http/get-json';
import { canPush } from '@/lib/bots/platform-abilities';
import { canManageGroups } from '@/lib/groups/cards';
import { cn } from '@/lib/shared/utils';
import { AssistantTab } from './assistant/assistant-tab';
import { SelfSwitch } from './assistant/self-switch';
import { AutoReplySwitch } from './auto-reply-switch';
import { STATE_TONE } from './bot-card';
import { AddressNotice, canCheckConnection, ConnectionNotice, useBotConnection, WebhookAddress } from './bot-connection';
import { BotSettingsForm } from './bot-settings-form';
import { BotStats } from './bot-stats';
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
import { UsesSwitch } from './groups/uses-switch';
import { ReplyEditor } from './reply-editor';
import type { ReplyOptions } from './reply-fields';
import { RunLog } from './run-log';
import type { BotFlow } from './special-cases';
import { UntoldNotice } from './untold-notice';
import { TeamSettings } from './team-settings';
import { PlatformMark } from './platform-mark';
import { usePlatformText } from './platform-text';
import { WechatAbilities } from './wechat-abilities';
import { useLivePoll } from './use-live-poll';
import { WebChatTab } from './web-chat-tab';

const TABS = [
  { key: 'reply', icon: Reply },
  { key: 'chat', icon: MessagesSquare },
  /** 只有网页聊天有 */
  { key: 'window', icon: PanelsTopLeft },
  /** 说了要管理群，或者有卡片开着才有 */
  { key: 'groups', icon: Users },
  /** 选了自己用才有，只有主人看得到 */
  { key: 'assistant', icon: BellRing },
  { key: 'log', icon: History },
  { key: 'settings', icon: Settings2 },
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
  schedules,
  mailReady,
  canEdit,
  canEditReplies,
  canDelete,
  canInvite,
  untold,
  others,
  uses,
  groupsOn: startedOn,
  isOwner,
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
  /** 用这个机器人的自动消息有几条 */
  schedules: number;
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
  /** 群管理里有没有卡片开着 */
  groupsOn: boolean;
  /** 是自己的机器人，不是以管理员身份看的 */
  isOwner: boolean;
}) {
  const t = useTranslations('BotHomeClient');
  const c = useTranslations('BotCard');
  const platformName = usePlatformText().name(bot.platform, ownName);
  const search = useSearchParams();
  const [groupsOn, setGroupsOn] = useState(startedOn);
  const managesGroups = canManageGroups(bot.platform) && (groupsOn || uses.includes('groups'));
  const canBeMine = isOwner && canPush(bot.platform);
  const isMine = canBeMine && uses.includes('self');
  const tabs = TABS.filter((x) => (x.key !== 'window' || bot.platform === 'web') && (x.key !== 'groups' || managesGroups) && (x.key !== 'assistant' || isMine));
  const tab: BotTab = tabs.find((x) => x.key === search.get('tab'))?.key ?? 'reply';
  /** 打开过的标签留在页面上，切走再回来，没保存的内容还在 */
  const [opened, setOpened] = useState<BotTab[]>([tab]);
  if (!opened.includes(tab)) setOpened([...opened, tab]);
  const refresh = useRefresh();
  /** 在群管理里改过通知哪里几次：设置那张表单要重新读，不然再保存会盖回去 */
  const [notified, setNotified] = useState(0);
  /** 带过设置几次：里面的内容都换了，几个标签要重新载入 */
  const [copies, setCopies] = useState(0);
  const copyFrom =
    canEditReplies && others.length > 0 ? (
      <CopySetup
        botId={bot.id}
        sources={others}
        onCopied={() => {
          setCopies((n) => n + 1);
          refresh();
        }}
      />
    ) : null;
  const isTelegram = bot.platform === 'telegram';
  const link = useBotConnection(bot.platform, bot.id, canCheckConnection(bot.platform) && bot.enabled);
  const broken = link.connection && !['connected', 'unknown'].includes(link.connection.state);

  /** 当前位置写在网址里：刷新还在这里，浏览器的后退也能回到上一个标签 */
  const go = (next: BotTab, extra: Record<string, string> = {}) => {
    const query = new URLSearchParams({ ...(next === 'reply' ? {} : { tab: next }), ...extra }).toString();
    // 点标签时会来两次，只记一次，后退才不会落空
    if (new URLSearchParams(window.location.search).toString() === query) return;
    window.history.pushState(null, '', query ? `?${query}` : window.location.pathname);
  };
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

  const gap = search.get('with') && tab === 'chat' ? 'mt-4 max-pad:mt-0' : 'mt-4 short:mt-2';
  const keep = (key: BotTab) =>
    opened.includes(key) ? { forceMount: true as const, className: cn('data-[state=inactive]:hidden', gap) } : { className: gap };
  const { state, failure } = item;
  const chatWith = tab === 'chat' ? search.get('with') : null;
  /** 手机上打开一个会话时，上面的内容先收起来 */
  const aside = chatWith ? 'max-pad:hidden' : undefined;
  const username = isTelegram ? link.connection?.username : undefined;
  const invite = link.connection?.state === 'connected' ? link.connection.invite : undefined;

  return (
    <div className={cn('space-y-6 short:space-y-3', chatWith && 'max-pad:space-y-0')}>
      <PageCrumb label={bot.name} />
      <header className={cn('flex items-center gap-x-3 sm:gap-x-4', aside)}>
        <PlatformMark platform={bot.platform} className="size-12" />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="console-page-title min-w-0 truncate">{bot.name}</h1>
            <StatusBadge status={broken ? 'danger' : STATE_TONE[state]}>{broken ? t('noMessages') : c(`state.${state}`)}</StatusBadge>
          </div>
          <p className="console-page-description flex flex-wrap items-center gap-x-2">
            {platformName}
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
          </p>
        </div>
        {canEdit && state !== 'address' && state !== 'plan' ? <AutoReplySwitch bot={bot} on={state !== 'off'} waiting={waiting.length} label /> : null}
      </header>

      <div className={cn('empty:hidden', aside)}>
        {state === 'address' && (!link.connection || link.connection.state === 'unknown') ? (
          <AddressNotice platform={bot.platform} platformName={platformName} botId={bot.id} token={token} />
        ) : (
          <ConnectionNotice {...link} platformName={platformName} canEdit={canEdit} />
        )}
      </div>
      {state === 'plan' ? (
        <Card className={cn('flex flex-row flex-wrap items-center gap-x-4 gap-y-3 p-4 text-sm', aside)} role="status">
          <TriangleAlert className="size-5 shrink-0 text-warning" aria-hidden />
          <p className="min-w-0 flex-1 basis-56">{c('todo.plan')}</p>
          {canInvite ? (
            <Button asChild size="sm">
              <Link href="/billing">{c('fix.plan')}</Link>
            </Button>
          ) : null}
        </Card>
      ) : null}
      {failure ? (
        <Card className={cn('flex flex-row items-start gap-4 p-4', aside)} role="status">
          <TriangleAlert className="size-5 shrink-0 text-destructive" aria-hidden />
          <div className="min-w-0 flex-1 space-y-1">
            <h2 className="text-sm font-semibold">{t('failing')} <LocalTime value={failure.at} /></h2>
            <FailureText error={failure.error} href={`/adapter/${bot.platform}/${bot.id}`} />
          </div>
        </Card>
      ) : null}

      <Tabs value={tab} onValueChange={(next) => go(next as BotTab)}>
        <TabsList className={cn('max-w-full overflow-x-auto', aside)}>
          {tabs.map(({ key, icon: Icon }) => (
            <TabsTrigger key={key} value={key} className="gap-1.5 max-[359px]:px-2">
              <Icon className="size-4 max-sm:hidden" aria-hidden />
              {t(`tab.${key}`)}
              {key === 'chat' && waiting.length > 0 ? (
                <span className="rounded-full bg-warning-soft px-1.5 text-[11px] font-medium leading-5 tabular-nums text-warning" aria-label={c('waiting', { count: waiting.length })}>
                  {waiting.length}
                </span>
              ) : null}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="reply" {...keep('reply')}>
          <ReplyEditor key={copies} copy={copyFrom} bot={bot} flows={flows} schedules={schedules} options={replyOptions} canEdit={canEditReplies} managesGroups={managesGroups && canEdit} />
        </TabsContent>
        <TabsContent value="chat" {...keep('chat')}>
          {opened.includes('chat') ? (
            <ChatPanel
              key={copies}
              platform={bot.platform}
              botId={bot.id}
              botPaused={state === 'off' || state === 'plan'}
              canSend={canEdit}
              selected={chatWith}
              onSelect={openChat}
              onThreads={onThreads}
              notice={untold ? <UntoldNotice botId={bot.id} onOpen={() => go('settings')} /> : null}
              aside={<ChatRules bot={bot} flows={flows} active={tab === 'chat'} onEdit={canEditReplies ? () => go('reply') : undefined} />}
            />
          ) : null}
        </TabsContent>
        <TabsContent value="window" {...keep('window')}>
          {opened.includes('window') ? <WebChatTab bot={bot} canEdit={canEdit} canUseImages={replyOptions.canUseImages} /> : null}
        </TabsContent>
        <TabsContent value="groups" {...keep('groups')}>
          {opened.includes('groups') && managesGroups ? (
            <GroupsTab
              key={copies}
              bot={bot}
              flows={flows}
              paused={state === 'off'}
              canEdit={canEdit}
              focus={search.get('card')}
              invite={invite}
              onNotify={() => {
                setNotified((n) => n + 1);
                refresh();
              }}
              onChanged={setGroupsOn}
            />
          ) : null}
        </TabsContent>
        <TabsContent value="assistant" {...keep('assistant')}>
          {opened.includes('assistant') && isMine ? <AssistantTab bot={bot} platformName={platformName} username={username} active={tab === 'assistant'} canEdit={canEdit} /> : null}
        </TabsContent>
        <TabsContent value="log" className="mt-4 grid items-start gap-4 2xl:grid-cols-[minmax(0,1fr)_30rem] 3xl:grid-cols-[minmax(0,1fr)_38rem]">
          <div className="min-w-0 2xl:order-last 2xl:sticky 2xl:top-4">
            <BotStats botId={bot.id} waiting={waiting.length} />
          </div>
          <RunLog
            query={new URLSearchParams({ platform: bot.platform, bot_id: bot.id }).toString()}
            initialShow={search.get('show') === 'failed' ? 'failed' : 'all'}
            waiting={waiting}
            onOpenChat={(peer) => openChat(`${peer.type}:${peer.id}`)}
          />
        </TabsContent>
        <TabsContent value="settings" {...keep('settings')}>
          <div className="max-w-3xl space-y-6 xl:max-w-none">
            <BotSettingsForm key={`${copies}.${notified}`} bot={bot} fields={fields} canEdit={canEdit} mailReady={mailReady} canUseImages={replyOptions.canUseImages} flows={flows} business={link.connection?.business} allowAccount={link.busy ? undefined : (account, allowed) => link.load('PATCH', { account, allowed })}>
              {isTelegram || bot.platform === 'web' || state === 'address' ? null : <WebhookAddress platform={bot.platform} botId={bot.id} />}
            </BotSettingsForm>
            {canManageGroups(bot.platform) ? <UsesSwitch botId={bot.id} uses={uses} anyOn={groupsOn} canEdit={canEdit} /> : null}
            {canBeMine ? <SelfSwitch botId={bot.id} uses={uses} canEdit={canEdit} /> : null}
            {bot.platform === 'discord' ? <DiscordLiveSwitch link={link} enabled={bot.enabled} canEdit={canEdit} /> : null}
            {canEdit && state !== 'address' ? (
              // 换了账号要重新读，不能把原来那个账号的菜单发布过去
              <div key={String(bot.config.appId ?? '')} className="grid items-start gap-6 empty:hidden xl:grid-cols-2">
                {canInvite ? <TeamSettings botId={bot.id} /> : null}
                <ChatMenu bot={bot} />
                {copyFrom ? (
                  <SettingsGroup icon={Copy} title={t('copyTitle')} hint={t('copyHint')}>
                    <div>{copyFrom}</div>
                  </SettingsGroup>
                ) : null}
                {bot.platform === 'wechat_mp' ? <WechatAbilities botId={bot.id} /> : null}
              </div>
            ) : null}
            {canDelete ? <DeleteBot bot={bot} /> : null}
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
