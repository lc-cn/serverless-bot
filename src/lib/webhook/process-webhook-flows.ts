import { flowProcessor } from '@/core';
import { Matcher } from '@/core/flow/matcher';
import { isWhole, toWords } from '@/lib/bots/match-words';
import { withOrder } from '@/lib/bots/reply-order';
import { handleOptOut } from '@/lib/broadcast/opt-out';
import { isChatting, nameForOwner, passToOwner, noteOwnerSaid, passAnswer, peekNudge, rememberNotice } from '@/lib/chat/answer-from-app';
import { calledFor } from '@/lib/chat/call-owner';
import { allowBotAction, allowPersonalReply } from '@/lib/security/rate-limit';
import { hasActed, isFailedFlowResult, isMerged, isPassed } from '@/core/flow/flow-run-policy';
import { appendEventLog } from '@/lib/kv/kv-logs';
import { getKvRedis } from '@/lib/data-layer';
import { getChatStore, storage } from '@/lib/persistence';
import type { ChatMessage } from '@/lib/persistence/chat-store';
import { getPlatformSettings } from '@/lib/platform-settings';
import type { Bot } from '@/core/bot';
import type { BotEvent, Message, MessageEvent, NoticeEvent, RequestEvent, SendTarget } from '@/types';
import { markWebhookFlowDedupeAfterSuccess } from '@/lib/webhook/webhook-flow-queue';
import type { FlowExecutionResult, StepResult } from '@/core/flow/types';
import {
  DEFAULT_BOT_SETTINGS,
  getBotSettings,
  getChatPausedUntil,
  type BotSettings,
  type ChatPeer,
} from '@/lib/bots/bot-settings';
import { handleMine } from '@/lib/assistant/handle';
import { whoseMessage, type Mine } from '@/lib/assistant/who';
import { isAnyOn, getGroupSettings } from '@/lib/groups/settings';
import { CARDS } from '@/lib/groups/cards';
import type { GroupContext } from '@/lib/groups/context';
import { guardMessage } from '@/lib/groups/guard';
import { communityIdOf } from '@/lib/groups/ids';
import { withoutCheck } from '@/lib/groups/outgoing';
import { noteJoined } from '@/lib/groups/members';
import { hearForSummary } from '@/lib/groups/summary';
import { greetNewcomer, handleJoinRequest, hearAnswer } from '@/lib/groups/welcome';
import { addExtras } from '@/lib/bots/reply-images';
import { recordBotStats, recordOutcome } from '@/lib/bots/bot-stats';
import { fillName } from '@/lib/bots/fill-name';
import { isScarce } from '@/lib/bots/hook-notice';
import { tellBroken, tellWaiting } from '@/lib/bots/owner-notice';
import { cancelsAsk } from '@/lib/customers/ask';
import { clearFailure, reportFailure } from '@/lib/bots/failure-alert';
import { peerOfTarget, withHistory } from '@/lib/chat/record-history';
import { noteContact } from '@/lib/customers/profile';
import { noteSettled } from '@/lib/follow-ups/store';
import { clearWaiting, getWaiting, markHandled, markWaiting, REASONS, type WaitingReason } from '@/lib/chat/waiting';
import { isWithin, withDay } from '@/lib/shared/work-hours';
import { angryWord, isJustThanks } from '@/lib/bots/reply-marks';
import { continueAsking, forgetAsking } from '@/lib/customers/asking';
import { dropWhenHeard } from '@/lib/follow-ups/store';
import { saveMood } from '@/lib/customers/profile';
import { loadCanvasFlows } from '@/lib/canvas/store';
import { messageTextFromMessageEvent, resolveChatMemoryPeer } from '@/lib/chat/chat-memory-peer';
import { platformNameOfGroup } from '@/lib/chat/peer-name';
import { groupLabel, memberLabel } from '@/lib/groups/label';

/** Webhook 收到消息事件时预热联系人/群组缓存（与面板一致） */
export async function cacheWebhookChatDirectory(params: {
  platform: string;
  botId: string;
  event: BotEvent;
}): Promise<void> {
  const { platform, botId, event } = params;
  const { groupId, groupName } = event as { groupId?: string; groupName?: string };
  if (event.type === 'message' && event.edited) return;
  // 通知里只有带群名称的才记，免得用编号盖掉原来的名称
  if (event.type !== 'message' && !(groupName && event.subType !== 'group_member_decrease')) return;
  const store = getChatStore();
  if (event.type === 'message' && event.sender?.userId) {
    await store.upsertContact({
      platform,
      botId,
      contact: {
        id: event.sender.userId,
        name: event.sender.fullName || event.sender.nickname || event.sender.userId,
        avatar: event.sender.avatar,
        role: event.sender.role,
      },
      groupId: event.subType === 'group' ? String((event as { groupId?: string }).groupId || '') : undefined,
    });
  }
  if (groupId) {
    await store.upsertGroup({
      platform,
      botId,
      group: { id: String(groupId), name: groupName || String(groupId) },
    });
  }
}

const LOOK_UP_SEC = 24 * 60 * 60;
const RETRY_LOOK_UP_SEC = 60 * 60;

/** 消息里没带名字和头像的，向平台查一次；一天最多查一次 */
export async function lookUpSender(bot: Bot, event: BotEvent): Promise<void> {
  const { platform, id: botId } = bot;
  if (platform !== 'qq' || event.type !== 'message' || (event as MessageEvent).subType !== 'private') return;
  const { userId, nickname, avatar, role } = event.sender;
  if (!userId || (nickname && avatar)) return;
  try {
    const key = `chat:looked-up:${botId}:${userId}`;
    if (!(await getKvRedis().set(key, 1, { nx: true, ex: LOOK_UP_SEC }))) return;
    const user = await bot.getUserDetail(userId);
    // 可能只是一时没查到
    if (!user) return void (await getKvRedis().set(key, 1, { ex: RETRY_LOOK_UP_SEC }));
    await getChatStore().upsertContact({ platform, botId, contact: { id: userId, name: user.name, avatar: user.avatar, role } });
  } catch (e) {
    console.warn('[Webhook] look up sender failed', e);
  }
}

const INBOUND_CHAT_CAP_PRIVATE = 500;
const INBOUND_CHAT_CAP_GROUP = 1000;

/** 将入站用户消息写入 ChatStore，供 Agent 滑动窗口记忆与面板消息列表使用（幂等：同 messageId 重复插入会被忽略）。 */
export async function appendInboundChatUserMessage(event: BotEvent): Promise<void> {
  if (event.type !== 'message') return;
  const me = event as MessageEvent;
  const peer = resolveChatMemoryPeer(event);
  if (!peer) return;
  const text = messageTextFromMessageEvent(me);
  if (!text.trim()) return;
  const store = getChatStore();
  const cap = me.subType === 'group' ? INBOUND_CHAT_CAP_GROUP : INBOUND_CHAT_CAP_PRIVATE;
  const message: ChatMessage = {
    id: me.messageId || me.id,
    role: 'user',
    text,
    timestamp: me.timestamp,
    peerId: peer.peerId,
    peerType: peer.peerType,
    from: peer.peerType === 'group' ? me.sender?.fullName || me.sender?.nickname : undefined,
    uid: peer.peerType === 'group' ? me.sender?.userId || undefined : undefined,
    inForm: me.inForm,
    // 访客刷新后还能看到自己发的图
    content: me.platform === 'web' && me.content.some((seg) => seg.type === 'image') ? me.content : undefined,
  };
  await store.appendMessage({
    platform: peer.platform,
    botId: peer.botId,
    peerId: peer.peerId,
    peerType: peer.peerType,
    message,
    cap,
  });
}

/** 机器人在这个会话里成功发出消息时通知 onReplied；发到别处（例如通知主人）的只告诉 onSent */
function watchReplies(bot: Bot, event: BotEvent, onReplied: () => void, onSent: (to: ChatPeer) => void): Bot {
  const here = resolveChatMemoryPeer(event);
  const isHere = (to: BotEvent | SendTarget) => {
    if (to === event) return true;
    const peer = 'platform' in to ? resolveChatMemoryPeer(to) : peerOfTarget(to);
    return Boolean(here && peer && peer.peerType === here.peerType && peer.peerId === here.peerId);
  };
  return new Proxy(bot, {
    get(target, prop) {
      if (prop === 'sendMessage' || prop === 'reply') {
        return async (to: BotEvent & SendTarget, message: Message) => {
          const result = await target[prop](to, message);
          if (result.success && isHere(to)) onReplied();
          const peer = result.success && !('platform' in to) ? peerOfTarget(to) : null;
          if (peer) onSent(peer);
          return result;
        };
      }
      if (prop === 'forward') {
        return async (to: SendTarget, from: MessageEvent) => {
          const result = await target.forward(to, from);
          if (result.success && isHere(to)) onReplied();
          return result;
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/** 主人是不是接手了这个会话 */
async function isTakenOver(event: BotEvent): Promise<boolean> {
  const peer = resolveChatMemoryPeer(event);
  if (!peer || peer.platform === 'sandbox') return false;
  return (await getChatPausedUntil(peer.botId, peer)) !== null;
}

/** first：每条消息只在开始时算一次次数，takenOver 是先读好的 */
async function isPaused(event: BotEvent, first?: { takenOver: Promise<boolean> }): Promise<boolean> {
  const peer = resolveChatMemoryPeer(event);
  if (!peer || peer.platform === 'sandbox') return false;
  try {
    if (await (first?.takenOver ?? isTakenOver(event))) return true;
    const personal = event.type === 'message' ? event.inPersonalAccount : undefined;
    if (!personal || !first) return false;
    // 对方也可能是别家的自动回复，太密就停下来等主人看
    return !personal.canReply || !(await allowPersonalReply(`${peer.botId}:${peer.peerId}`));
  } catch (e) {
    console.warn('[Webhook] read paused chat failed', e);
    return false;
  }
}

type Snapshot = Parameters<typeof flowProcessor.process>[2];

/** 这句话正好是别的回复要的词（多半是点了按钮），或者说到了要找真人的词 */
function isAnotherAsk(event: MessageEvent, { flows, jobs, triggers }: Snapshot): 'human' | 'word' | undefined {
  const said = messageTextFromMessageEvent(event).trim().toLowerCase();
  const calls = new Set(jobs.filter((j) => j.steps.some((s) => s.type === 'ask_human')).map((j) => j.id));
  const hits = (human: boolean) => flows.some((flow) => {
    if (flow.jobIds.some((id) => calls.has(id)) !== human) return false;
    return triggers.some((x) => {
      const bots = x.scope?.adapter?.allowBotIds;
      if (!flow.enabled || !x.enabled || x.eventType !== 'message' || !flow.triggerIds.includes(x.id) || (bots?.length && !bots.includes(event.botId))) return false;
      return (human && x.match.type !== 'always') || isWhole(x.match) ? Matcher.match(event, x.match) : (toWords(x.match) ?? []).some((w) => w.toLowerCase() === said);
    });
  });
  return hits(true) ? 'human' : hits(false) ? 'word' : undefined;
}

const isChatterLimited = (r: FlowExecutionResult) => r.rateLimited === 'chatter';

const isAiAnswer = ({ success, data }: StepResult) =>
  success && (data as { type?: string } | undefined)?.type === 'llm_agent' && !(data as { merged?: boolean }).merged;

/** 自动回复出错时告诉对方和主人；恢复正常后清除提醒。这里出错不影响已经完成的回复 */
async function followUp(params: {
  event: BotEvent;
  bot: Bot;
  results: FlowExecutionResult[];
  settings: BotSettings;
  replied: boolean;
  /** 这次出错的流程还会再运行 */
  willRetry: boolean;
}): Promise<void> {
  const { event, bot, results, settings, willRetry } = params;
  let { replied } = params;
  try {
    // 次数用完不重试，马上告诉对方；它不算出错，不能盖住其他流程的真实错误
    if (results.some(isChatterLimited) && settings.aiLimitReply && !replied) {
      replied = (await withHistory(bot).reply(event, [{ type: 'text', data: { text: settings.aiLimitReply } }])).success;
    }
    const failed = results.find((r) => r.error && (r.matched || r.budgetExceeded) && !isChatterLimited(r));
    if (!failed) {
      if (event.platform !== 'sandbox') {
        await clearFailure(bot.id, results.filter((r) => r.matched && !r.error && !isMerged(r)).map((r) => r.flowId));
      }
      return;
    }
    if (willRetry) return;
    // 先回了“稍等”、后面查询或 AI 却失败的，对方还在等结果
    const promised = /Step '(?:call_api|llm_agent)' failed/.test(failed.error!);
    if (event.type === 'message' && settings.failureReply && (!replied || promised)) {
      await withHistory(bot).reply(event, [{ type: 'text', data: { text: settings.failureReply } }]);
    }
    if (event.platform !== 'sandbox') {
      await reportFailure(
        bot,
        { at: Date.now(), flowId: failed.flowId, error: failed.error! },
        settings.alertEmail,
      );
      await tellBroken(bot, settings);
    }
  } catch (e) {
    console.warn('[Webhook] failure follow-up failed', e);
  }
}

/** 流程走完后留下的、要主人来回的事 */
function needsOf(results: FlowExecutionResult[], filled?: string): { reason: WaitingReason; said?: string } | undefined {
  const done = results.flatMap((r) => r.jobs.flatMap((j) => j.steps)).flatMap((s) => (s.success && s.data ? [s.data as { filled?: string; needs?: WaitingReason }] : []));
  const said = filled ?? done.find((x) => x.filled)?.filled;
  const reasons = done.flatMap((x) => x.needs ?? []);
  const reason = REASONS.find((x) => reasons.includes(x) || (x === 'filled' && said !== undefined));
  return reason && { reason, said };
}

/** 群里问的：写明是谁、在哪个群 */
const nameInGroup = async (bot: Bot, event: MessageEvent): Promise<string> => {
  const id = String(event.groupId ?? '');
  const name = await platformNameOfGroup(bot, id);
  const zh = /\p{Script=Han}/u.test(messageTextFromMessageEvent(event) + name);
  return `${memberLabel(bot.platform, { id: event.sender.userId, name: event.sender.nickname }, zh)}${zh ? '（' : ' ('}${groupLabel(bot.platform, { id, name }, zh)}${zh ? '）' : ')'}`;
};

const GROUP_TELL_MS = 10 * 60_000;
/** 提醒只发到个人微信时，隔这么久才再说 */
const SCARCE_TELL_MS = 3 * 60 * 60_000;
/** 连着来的两句同时处理完时，只说一次 */
const firstToTell = async (botId: string, peer: ChatPeer, what: string | number) =>
  (await getKvRedis().set(`bots:told:${botId}:${peer.peerId}:${what}`, 1, { nx: true, ex: SCARCE_TELL_MS / 1000 }).catch(() => 1)) != null;

/** 一个群一天最多为没答上来的说这么多次，再多的在“会话”里看 */
const GROUP_TOLD_PER_DAY = 20;
const groupHasRoom = async (botId: string, groupId: string) => (await getKvRedis().incr(`bots:told-group:${botId}:${groupId}:${Math.floor(Date.now() / 86_400_000)}`, 86_400).catch(() => 1)) <= GROUP_TOLD_PER_DAY;

const AWAY_SEC = 6 * 60 * 60;

/** 不在人工回复的时间里：告诉对方什么时候回。自己写了下班留言的流程已经说过，不再说 */
async function sayAway(bot: Bot, event: BotEvent, { hours, timezone }: BotSettings, reason: WaitingReason): Promise<void> {
  const peer = resolveChatMemoryPeer(event);
  if (!hours?.reply || reason === 'left' || peer?.peerType !== 'contact') return;
  try {
    if (isWithin(hours, timezone)) return;
    const key = `bots:away:${bot.id}:${event.platform}:${peer.peerId}`;
    if (event.platform !== 'sandbox' && (await getKvRedis().set(key, 1, { nx: true, ex: AWAY_SEC })) == null) return;
    await withHistory(bot).reply(event, [{ type: 'text', data: { text: fillName(withDay(hours.reply, hours, timezone), event.sender?.nickname) } }]);
  } catch (e) {
    console.warn('[Webhook] away reply failed', e);
  }
}

/** 群管理出错时当成没打开，不能耽误回答 */
const orFalse = (what: string, work: Promise<boolean>): Promise<boolean> =>
  work.catch((e) => {
    console.warn(`[groups] ${what} failed`, String(e).slice(0, 200));
    return false;
  });

/** 加载快照并执行 Flow + 事件日志（Webhook 同步路径与异步 worker 共用） */
export async function runWebhookFlowPipeline(params: {
  platform: string;
  botId: string;
  event: BotEvent;
  bot: Bot;
  traceId: string;
  /** 重试时只运行这些流程 */
  onlyFlowIds?: string[];
  /** 出错后还会重试，先不告诉对方和主人 */
  willRetry?: boolean;
  /** 之前几次执行里已经回复过对方 */
  replied?: boolean;
  /** 这次执行里回复了对方 */
  onReplied?: () => void;
  /** 要对对方说的都说完了，剩下的只是记录和告诉主人 */
  onAnswered?: () => void;
  /** 归不归私人助手管；没传时在这里问 */
  mine?: Mine | null;
}): Promise<Awaited<ReturnType<typeof flowProcessor.process>>> {
  const { platform, botId, event, traceId, onlyFlowIds } = params;
  if (event.type === 'notice' && event.ownerSaid) {
    await noteOwnerSaid(params.bot, event.ownerSaid);
    return [];
  }
  // 要在写进任何地方之前
  const mine = onlyFlowIds ? null : params.mine === undefined ? await whoseMessage(params.bot, event) : params.mine;
  if (mine) {
    await params.bot.noteIncoming(event).catch((e) => console.warn(`[trace:${traceId}] [Webhook] noteIncoming failed`, e));
    try {
      await handleMine(params.bot, mine);
    } finally {
      await params.bot.finishEvent(event);
    }
    params.onAnswered?.();
    if ((await getPlatformSettings()).webhookFlowDedupeOnSuccessOnly) await markWebhookFlowDedupeAfterSuccess(platform, botId, event.id).catch((e) => console.warn('[Webhook] markWebhookFlowDedupeAfterSuccess failed', e));
    return [];
  }
  // 点了带编号的按钮：不是对方说的话，没人认领就应答一下、丢掉
  if (event.type === 'message' && event.tapped !== undefined) {
    await params.bot.noteIncoming(event).catch((e) => console.warn(`[trace:${traceId}] [Webhook] noteIncoming failed`, e));
    await params.bot.finishEvent(event);
    params.onAnswered?.();
    return [];
  }
  const startedAt = Date.now();
  let replied = params.replied ?? false;
  /** 这次运行里发到别处的消息都发给了谁 */
  const told = new Set<string>();
  const bot = watchReplies(
    params.bot,
    event,
    () => {
      replied = true;
      params.onReplied?.();
    },
    (to) => told.add(`${to.peerType}:${to.peerId}`),
  );
  const owner = bot.ownerId ?? null;
  // 数据库在别处，每次读写都要等一个来回，互不相干的一起做
  const loading = Promise.all([
    storage.getWebhookFlowRuntimeSnapshot(owner),
    owner ? loadCanvasFlows(owner, { id: botId, platform }, (event as { groupId?: string }).groupId) : { flows: [], jobs: [], triggers: [], plans: new Set<string>() },
  ]);
  // 暂停等情况用不到，读取失败也不该影响；用到时照常抛出
  loading.catch(() => undefined);
  const takenOver = isTakenOver(event);
  takenOver.catch(() => undefined);
  const nudged = event.type === 'message' && !onlyFlowIds ? peekNudge(params.bot, event as MessageEvent) : undefined;
  const from = platform !== 'sandbox' && !onlyFlowIds ? resolveChatMemoryPeer(event) : null;
  const communityId = platform === 'sandbox' || onlyFlowIds ? null : communityIdOf(event);
  const inGroup = event.type === 'message' && event.subType === 'group';
  const note = async () => {
    if (event.type !== 'message' || event.edited) return;
    await appendInboundChatUserMessage(event).catch((e) => console.warn(`[trace:${traceId}] [Webhook] appendInboundChatUserMessage failed`, e));
  };
  /** 打开了清理违规的群，先查完再存 */
  const readCards = async (id: string) => {
    const found = await getGroupSettings(botId, id);
    if (inGroup && !found.cleanup.enabled) await note();
    return found;
  };
  const [settings, cards] = await Promise.all([
    getBotSettings(botId).catch((e) => {
      // 刚升级、还没执行数据库迁移时没有这张表，按默认设置继续回复
      console.warn(`[trace:${traceId}] [Webhook] bot settings unavailable`, e);
      return DEFAULT_BOT_SETTINGS;
    }),
    communityId ? readCards(communityId) : null,
    inGroup && communityId ? undefined : note(),
    // 对方又说话了，约好“没下文再问”的就不问了；要在流程重新约之前
    from?.peerType === 'contact' ? dropWhenHeard(botId, from.peerId) : undefined,
  ]);

  // ---------- 群管理 ----------
  /** 有卡片打开着时才有 */
  const group: GroupContext | null = communityId && cards && CARDS.some((c) => cards[c].enabled) ? { bot: params.bot, event, communityId, settings: cards, botSettings: settings } : null;
  // 关了自动回复、主人接手了会话时也照样查
  const moderated = Boolean(event.type === 'message' && group?.settings.cleanup.enabled && bot.isMemberSpeech(event) && (await orFalse('guard', guardMessage(group as GroupContext<MessageEvent>))));
  if (moderated || (event.type === 'message' && event.edited)) {
    // 违规的不存、不回答、不算进统计；改过的消息只查这一次
    params.onAnswered?.();
    return [];
  }
  if (inGroup && cards?.cleanup.enabled) await note();
  if (event.type === 'notice' && event.subType === 'group_member_increase' && !event.ownStatus && group) {
    // 要知道进群多久，和欢不欢迎没关系。Discord 没设系统消息频道时 happening 是空的，也要记
    for (const { id, name } of event.people ?? [{ id: event.sender.userId, name: event.sender.nickname }]) {
      await noteJoined({ botId, communityId: group.communityId, userId: id, name }, event.timestamp).catch((e) => console.warn('[groups] note joined failed', String(e).slice(0, 200)));
    }
  }

  try {
    await bot.noteIncoming(event);
  } catch (e) {
    console.warn(`[trace:${traceId}] [Webhook] noteIncoming failed`, e);
  }

  /** 专门为刚关注、刚加好友搭了流程的，由流程来欢迎 */
  const hasOwnGreeting = async () => (await loading)[1].triggers.some((x) => x.scope?.event?.allowHappenings?.includes('follow'));

  /** 自己搭了流程来管这件事的，由流程来做，不做两遍 */
  const hasOwnFlow = async (what: 'join' | 'request') => (await loading)[1].triggers.some((x) => (what === 'request' ? x.eventType === 'request' : x.scope?.event?.allowHappenings?.includes('join')));
  /** 群管理的卡片处理了这件事 */
  const byCard = async (): Promise<boolean> => {
    if (event.type === 'message' && event.subType === 'private') {
      return platform === 'telegram' && !onlyFlowIds && (await orFalse('hear answer', isAnyOn(botId, 'welcome').then((on) => on && hearAnswer(params.bot, event))));
    }
    if (!group) return false;
    if (event.type === 'message') return group.settings.summary.enabled && orFalse('hear for summary', hearForSummary(group as GroupContext<MessageEvent>));
    if (!group.settings.welcome.enabled) return false;
    if (event.type === 'request') return !(await hasOwnFlow('request')) && orFalse('join request', handleJoinRequest(group as GroupContext<RequestEvent>));
    return event.happening === 'join' && !settings.paused && !(await hasOwnFlow('join')) && orFalse('greet', greetNewcomer(group as GroupContext<NoticeEvent>));
  };

  /** 配置错误、次数上限这类失败不会重试 */
  const willRetry = (r: FlowExecutionResult[]) => Boolean(params.willRetry) && r.some(isFailedFlowResult);
  let results: Awaited<ReturnType<typeof flowProcessor.process>> = [];
  // 出错时的道歉不算回复
  let answered = false;
  /** 群里的闲聊，不是对机器人说的 */
  let chatter = false;
  /** 对方岔开问的事没人回答 */
  let unsure = false;
  /** 这条消息要主人来回的原因，和告诉主人时写的话 */
  let needs: { reason: WaitingReason; said?: string } | undefined;
  /** 只约时间的流程，不对对方说话，和回答一起跑 */
  let planning: Promise<void> | undefined;
  let handledBy: 'group' | 'off' | 'paused' | 'welcome' | 'limited' | 'passed' | 'merged' | 'optout' | undefined;
  try {
    // 主人引用提醒回话，转给对方；暂停时也可以
    if (event.type === 'message' && !onlyFlowIds && (await passAnswer(params.bot, event as MessageEvent, { peeked: nudged }))) {
      handledBy = 'passed';
      answered = true;
    } else if (event.type === 'message' && platform !== 'sandbox' && !onlyFlowIds && (await handleOptOut(bot, event as MessageEvent))) {
      // 暂停或由主人接手时也要能退订
      handledBy = 'optout';
      answered = true;
    } else if (await byCard()) {
      handledBy = 'group';
      answered = true;
    } else if (settings.paused && platform !== 'sandbox') {
      // “试一试”不受暂停影响
      handledBy = 'off';
    } else if (await isPaused(event, { takenOver })) {
      handledBy = 'paused';
    } else if ((settings.welcome || settings.welcomeExtras.image) && bot.isGreeting(event) && !(await hasOwnGreeting())) {
      const started = Date.now();
      const sent = await withHistory(bot).reply(event, addExtras([{ type: 'text', data: { text: fillName(settings.welcome, event.sender?.nickname) } }], settings.welcomeExtras));
      handledBy = 'welcome';
      const result: FlowExecutionResult = {
        flowId: 'welcome',
        matched: true,
        executed: true,
        jobs: [],
        error: sent.success ? undefined : sent.error || 'send failed',
        duration: Date.now() - started,
      };
      // 没发出去时和流程出错一样处理：重试，并提醒主人
      if (result.error) results = [result];
      answered = sent.success;
      await followUp({ event, bot, results: [result], settings, replied: true, willRetry: willRetry(results) });
    } else {
      const [saved, canvases] = await loading;
      chatter =
        // QQ 的群主可以打开“接收全部消息”，这时也只插关键词的话
        event.type === 'message' && event.subType === 'group' && (settings.groupMentionOnly || platform === 'qq') && !(await bot.isAddressed(event));
      const { plans } = canvases;
      const snapshot = {
        flows: withOrder([...saved.flows, ...canvases.flows.filter((f) => !plans.has(f.id))], settings.replyOrder),
        jobs: [...saved.jobs, ...canvases.jobs],
        triggers: [...saved.triggers, ...canvases.triggers].filter((x) => !chatter || x.match.type !== 'always'),
      };
      // 只约时间的流程记下来，同时照常回答：不管是关键词、AI 还是正在问资料
      if (plans.size && event.type === 'message' && event.subType === 'private' && !onlyFlowIds) {
        planning = (async () => {
          const planned = await flowProcessor.process(event, bot, { ...snapshot, flows: canvases.flows.filter((f) => plans.has(f.id)) }, { traceId });
          const failed = planned.find((r) => r.error);
          if (failed) await reportFailure(bot, { at: Date.now(), flowId: failed.flowId, error: failed.error! }, settings.alertEmail).catch(() => undefined);
          await clearFailure(bot.id, planned.filter((r) => r.matched && !r.error).map((r) => r.flowId)).catch(() => undefined);
        })();
        planning.catch(() => undefined);
      }
      // “我要取消预订”里有“预订”，但不是要开始问资料。没有别的流程能答时要主人来
      let callsOff = false;
      if (event.type === 'message' && cancelsAsk(messageTextFromMessageEvent(event as MessageEvent))) {
        const asking = new Set(canvases.jobs.filter((j) => j.steps.some((s) => s.type === 'ask_customer')).map((j) => j.id));
        const wordless = new Set(snapshot.triggers.filter((x) => x.match.type === 'always' || cancelsAsk(x.match.pattern)).map((x) => x.id));
        const all = snapshot.flows;
        snapshot.flows = all.filter((f) => !f.jobIds.some((id) => asking.has(id)) || f.triggerIds.some((id) => wordless.has(id)));
        const dropped = new Set(all.filter((f) => !snapshot.flows.includes(f)).flatMap((f) => f.triggerIds));
        callsOff = event.subType === 'private' && snapshot.triggers.some((x) => dropped.has(x.id) && Matcher.match(event as MessageEvent, x.match));
      }
      const without = (id: string) => ({ ...snapshot, flows: snapshot.flows.filter((f) => f.id !== id) });
      // 正在问资料时先当成回答；在问别的、点了按钮或要找真人时照常回答，再接着问
      const asks = !onlyFlowIds && event.type === 'message' && event.subType === 'private' && canvases.jobs.some((j) => j.steps.some((s) => s.type === 'ask_customer'));
      const turn = asks ? await continueAsking(bot, event as MessageEvent, (id) => isAnotherAsk(event as MessageEvent, without(id)), traceId) : null;
      results = turn && 'results' in turn ? turn.results : await flowProcessor.process(turn?.event ?? event, bot, turn ? without(turn.without) : snapshot, { traceId, onlyFlowIds });
      // 交给了后面的流程，不算是它处理的
      results = results.map((r) => (isPassed(r) ? { ...r, matched: false } : r));
      const ofCanvas = new Set(canvases.flows.map((f) => f.id));
      results = results.map((r) => (turn || (ofCanvas.has(r.flowId) && hasActed(r)) ? { ...r, noRetry: true } : r));
      answered = replied;
      if (turn && 'after' in turn && turn.after && !(await isPaused(event))) {
        // 出错和次数用完另有话说，合并的由后一条回答
        const handled = replied || results.some((r) => r.error || isMerged(r));
        unsure = await turn.after(handled).catch((e) => {
          console.warn(`[trace:${traceId}] [Webhook] ask again failed`, e);
          return !handled;
        });
      }
      await followUp({ event, bot, results, settings, replied, willRetry: willRetry(results) });
      if (results.some(isChatterLimited)) handledBy = 'limited';
      else if (!answered && results.some(isMerged)) handledBy = 'merged';
      // 只拦下了问资料的，没有别的流程能答：先应一声，再叫主人
      callsOff = callsOff && !turn && !answered && !results.some((r) => r.matched);
      if (callsOff) {
        const zh = /\p{Script=Han}/u.test(messageTextFromMessageEvent(event as MessageEvent));
        answered = await withHistory(bot).reply(event, [{ type: 'text', data: { text: zh ? '收到，我转告一下，稍后有人回复你。' : 'Got it. I’ll pass this on and someone will get back to you.' } }]).then((x) => x.success, () => false);
      }
      needs = needsOf(results, turn && 'filled' in turn ? turn.filled : undefined) ?? (unsure || handledBy === 'limited' ? { reason: 'unsure' } : callsOff ? { reason: 'human' } : undefined);
      if (needs) await sayAway(bot, event, settings, needs.reason);
    }
  } finally {
    await bot.finishEvent(event);
  }

  params.onAnswered?.();
  // 主人接手以后不再等他回答资料
  const forgetting = handledBy === 'off' || handledBy === 'paused' || handledBy === 'optout' ? forgetAsking(event) : undefined;

  const peer = event.type === 'message' && platform !== 'sandbox' ? resolveChatMemoryPeer(event) : null;
  /** 机器人停着时，这句话已经转给了之前叫的人 */
  let forwarded = false;
  /** 又填完了一份资料 */
  const filled = needs?.said !== undefined;
  const noteWaiting = async () => {
    if (peer?.peerType === 'contact') {
      if (handledBy !== 'passed') {
        await noteContact(botId, peer.peerId, messageTextFromMessageEvent(event as MessageEvent)).catch((e) => console.warn('[Webhook] note contact failed', e));
      }
      if (needs?.said !== undefined) await noteSettled(botId, peer.peerId);
      if ((handledBy === 'off' || handledBy === 'paused') && !bot.isGreeting(event)) {
        const angry = angryWord(messageTextFromMessageEvent(event as MessageEvent));
        // 主人回过、客人应了一声“好的谢谢”：话照样转给主人，不算还在等
        const settled = (await isChatting(botId, peer)) && isJustThanks(messageTextFromMessageEvent(event as MessageEvent)) && !(await getWaiting(botId, peer));
        const marked = !settled && (await markWaiting(botId, peer, angry ? 'upset' : 'missed'));
        // 已经标着急时，AI 写的原因更清楚，不换
        if (angry && marked) await saveMood(botId, peer.peerId, `“${angry}”`, Date.now()).catch((e) => console.warn('[Webhook] save mood failed', e));
        forwarded = await passToOwner(params.bot, peer, event.sender?.nickname || peer.peerId, messageTextFromMessageEvent(event as MessageEvent)).catch((e) => (console.warn('[Webhook] tell owner failed', e), false));
        // 转到了才算说完了：没转到时，那句“好的”可能是在答主人问的事
        if (settled) await (forwarded ? markHandled(botId, peer) : markWaiting(botId, peer, 'missed')).catch((e) => console.warn('[Webhook] mark handled failed', e));
        const owner = handledBy === 'paused' && !forwarded ? await calledFor(botId, peer) : null;
        if (owner && (await allowBotAction(bot.ownerId || 'global'))) {
          const said = messageTextFromMessageEvent(event as MessageEvent);
          const name = await nameForOwner(params.bot, peer, event.sender?.nickname || peer.peerId, said);
          try {
            const sent = await withoutCheck(() => params.bot.sendMessage(owner, [{ type: 'text', data: { text: `🔔 ${name}: ${said}`.slice(0, 4000) } }]));
            forwarded = sent.success;
            await rememberNotice(params.bot, owner, sent, { ...peer, name, said });
          } catch (e) {
            console.warn('[Webhook] tell owner failed', e);
          }
        }
      } else if (needs) await markWaiting(botId, peer, needs.reason);
      else if (results.some((r) => r.error && r.matched && !isChatterLimited(r)) && !willRetry(results)) await markWaiting(botId, peer, 'failed');
      else if (answered) await clearWaiting(botId, peer, 'failed');
    }
    // 群里和说话的人无关，只按这一次的原因记
    if (peer?.peerType === 'group' && needs && handledBy !== 'limited') await markWaiting(botId, peer, needs.reason);
    // 刚开始等的才说，主人没回以前不重复提醒；又填完一份资料的每次都说。出错另有提醒；已经叫过人的，后面的话转给他了
    const waits = peer && (needs || handledBy === 'off' || handledBy === 'paused') ? await getWaiting(botId, peer) : null;
    /** 群里问的可能是不同的人：每个人没答上来都说，同一个人十分钟里只说一次 */
    const inGroup = peer?.peerType === 'group' && needs !== undefined && handledBy !== 'limited';
    const scarce = isScarce(settings);
    const tellMs = scarce ? SCARCE_TELL_MS : GROUP_TELL_MS;
    /** 早先就在等的人，机器人停着时又来说话：没人听见，也要说，十分钟一次 */
    const unheard = (handledBy === 'off' || handledBy === 'paused') && Boolean(waits && !filled && !inGroup && peer?.peerType === 'contact' && waits.at < startedAt - (scarce ? SCARCE_TELL_MS : 0) && !bot.isGreeting(event));
    if (peer && waits && (filled || inGroup || unheard || (waits.at >= startedAt && waits.reason !== 'failed')) && !forwarded && (await firstToTell(botId, peer, filled ? event.id : inGroup ? `${scarce ? '' : event.sender?.userId}:${Math.floor(startedAt / tellMs)}` : unheard ? `more:${Math.floor(startedAt / tellMs)}` : waits.at)) && (!inGroup || (await groupHasRoom(botId, peer.peerId)))) {
      await tellWaiting(
        params.bot,
        settings,
        { ...peer, name: inGroup ? await nameInGroup(params.bot, event as MessageEvent) : event.sender?.nickname || peer.peerId, reason: filled ? 'filled' : inGroup ? needs!.reason : unheard ? (needs?.reason ?? 'missed') : waits.reason, said: needs?.said ?? messageTextFromMessageEvent(event as MessageEvent) },
        told,
      ).catch((e) => console.warn('[Webhook] tell owner failed', e));
    }
  };

  // “试一试”的结果直接显示在页面上，不写运行记录
  const noteRun = async () => {
    if (platform !== 'sandbox') try {
      await appendEventLog(platform, botId, {
        id: event.id,
        type: event.type,
        subType: (event as { subType?: string }).subType,
        platform,
        botId,
        timestamp: Date.now(),
        sender: { userId: event.sender?.userId, name: event.sender?.fullName || event.sender?.nickname },
        groupId: (event as { groupId?: string }).groupId,
        summary: {
          text: event.type === 'message' ? messageTextFromMessageEvent(event as MessageEvent).slice(0, 200) : undefined,
          handledBy,
          needs: needs?.reason,
          flowResults: results.filter((r) => !isChatterLimited(r)).map((r) => ({
            flowId: r.flowId,
            matched: r.matched,
            executed: r.executed,
            duration: r.duration,
            error: r.error,
          })),
        },
      });
    } catch (e) {
      console.warn('[Webhook] appendEventLog failed', e);
    }
  };

  const count = async () => {
    if (event.type === 'message' && platform !== 'sandbox') {
      const failed = results.some((r) => r.matched && r.error && !isChatterLimited(r));
      const retrying = willRetry(results);
      try {
        const stats = recordBotStats(botId, event.sender?.userId, {
          // 重试时不重复计数；主人引用提醒回客人的不算。连着说几句、合在一起答的都算答了
          received: onlyFlowIds || handledBy === 'passed' ? 0 : 1,
          // 先回了“稍等”、后来出错的只算出错
          replied: handledBy !== 'passed' && !failed && !retrying && (answered || params.replied || handledBy === 'merged') ? 1 : 0,
          ai: results.some((r) => !(retrying && isFailedFlowResult(r)) && r.jobs.some((j) => j.steps.some(isAiAnswer))) ? 1 : 0,
          failed: failed && !retrying ? 1 : 0,
        });
        // 停着的时候说的话也要主人来回；资料问齐了是好事，不算
        const yours = !retrying && ((needs && needs.reason !== 'filled') || (event.subType === 'private' && !bot.isGreeting(event) && (handledBy === 'off' || handledBy === 'paused')));
        await Promise.all([stats, recordOutcome(botId, { needed: yours ? 1 : 0, handed: yours && !failed && (answered || params.replied) ? 1 : 0, filled: filled ? 1 : 0 })]);
      } catch (e) {
        console.warn('[Webhook] record stats failed', e);
      }
    }
  };

  // 互不相干的一起做，下一条消息不用等
  const ignored = chatter && !results.some((r) => r.matched);
  await Promise.all([planning, forgetting, noteWaiting(), ...(ignored ? [] : [noteRun(), count()])]);
  if (ignored) return results;

  const succeeded = !results.some(isFailedFlowResult);
  if (succeeded && (await getPlatformSettings()).webhookFlowDedupeOnSuccessOnly) {
    try {
      await markWebhookFlowDedupeAfterSuccess(platform, botId, event.id);
    } catch (e) {
      console.warn('[Webhook] markWebhookFlowDedupeAfterSuccess failed', e);
    }
  }

  return results;
}
