import type { Bot } from '@/core/bot';
import { TriggerScopeChecker } from '@/core/flow/trigger-scope-checker';
import { listOwnerCanvases } from '@/lib/canvas/store';
import { storage } from '@/lib/persistence';
import type { BotConfig, MessageEvent, Trigger } from '@/types';
import { listThreads, type ChatThread } from '@/lib/chat/threads';
import { CARDS, hasCard, type Card } from '@/lib/groups/cards';
import { listCommunities } from '@/lib/groups/communities';
import { listGroupSettings } from '@/lib/groups/settings';
import { listNotices } from '@/lib/notices/store';
import { getBotSettings } from './bot-settings';
import { canAssist } from './platform-abilities';
import { getBotStats, STATS_DAYS, type BotCounts } from './bot-stats';
import { getLastFailure, type BotFailure } from './failure-alert';
import { isBotReached } from './webhook-seen';

/** 首页最多列这么多个会话 */
export const RECENT = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

/** plan 付费版到期，超出免费数量被暂停；off 暂停了自动回复；address 平台那边还没填地址；silent 还什么都没让它做；stopped 设置过但都停用了 */
export type BotState = 'plan' | 'on' | 'off' | 'address' | 'silent' | 'stopped';
/** 它现在做哪些事 */
export type BotDoes = {
  reply: 'on' | 'stopped' | 'none';
  /** 群管理里开着的卡片 */
  groups: Card[];
  /** 清理违规开着，但每个群都还在试运行，没有真的删 */
  cleanupTrial: boolean;
  /** 自动消息：开着的和一共的 */
  auto: { on: number; all: number };
  /** 主人自己也用它当助手 */
  assistant: boolean;
};
type Counts = Pick<BotCounts, 'received' | 'replied' | 'failed'>;
export type BotListItem = {
  id: string;
  platform: string;
  name: string;
  state: BotState;
  /** 填好地址以后的状态，页面上刚查到已经接通时用它 */
  ready: Exclude<BotState, 'address'>;
  does: BotDoes;
  /** 停用的旧机器人连平台都没有接，恢复时要一起接上 */
  enabled: boolean;
  day: Counts;
  week: Counts;
  /** 近 7 天里在等主人回复的会话 */
  waiting: ChatThread[];
  /** 不用等主人回的会话，最近的在前 */
  recent: ChatThread[];
  /** 近 30 天没有人来过，也没有留着的会话 */
  quiet: boolean;
  failure: BotFailure | null;
};

/** 归属用户的消息流程作用于哪些机器人；on 为启用的，stopped 为停用的 */
type Canvases = Map<string, Awaited<ReturnType<typeof listOwnerCanvases>>>;
const ownersOf = (bots: BotConfig[]) => [...new Set(bots.flatMap((b) => b.ownerId ?? []))];

async function botsWithReplies(bots: BotConfig[], canvases: Canvases): Promise<{ on: Set<string>; stopped: Set<string> }> {
  const owners = ownersOf(bots);
  const loaded = new Map(
    await Promise.all(
      owners.map(async (id) => {
        const [flows, triggers] = await Promise.all([
          storage.listFlowsForUser(id, 'message'),
          storage.listTriggersForUser(id, 'message'),
        ]);
        // 到点开始的算自动消息，不算回复
        const saved = canvases.get(id)!.filter((c) => c.event !== 'time');
        const used = new Set(flows.filter((f) => f.enabled).flatMap((f) => f.triggerIds));
        const isOn = (t: Trigger) => t.enabled && used.has(t.id);
        const inFlow = new Set(flows.flatMap((f) => f.triggerIds));
        return [
          id,
          {
            on: triggers.filter(isOn),
            stopped: triggers.filter((t) => !isOn(t) && inFlow.has(t.id)),
            canvases: new Set(saved.map((c) => c.botId)),
            working: new Set(saved.filter((c) => c.enabled).map((c) => c.botId)),
          },
        ] as const;
      }),
    ),
  );
  const covers = (bot: BotConfig, triggers: readonly Trigger[]) =>
    triggers.some((trigger) =>
      (['private', 'group'] as const).some((subType) =>
        TriggerScopeChecker.passes(
          { type: 'message', subType, platform: bot.platform, botId: bot.id } as MessageEvent,
          bot as unknown as Bot,
          trigger.scope,
        ),
      ),
    );
  // 没有归属的机器人执行全局流程，这里不判断
  const on = bots.filter((bot) => !bot.ownerId || covers(bot, loaded.get(bot.ownerId)!.on) || loaded.get(bot.ownerId)!.working.has(bot.id));
  const stopped = bots.filter((bot) => {
    const all = bot.ownerId ? loaded.get(bot.ownerId)! : null;
    return all && (all.canvases.has(bot.id) || covers(bot, all.stopped));
  });
  return { on: new Set(on.map((b) => b.id)), stopped: new Set(stopped.map((b) => b.id)) };
}

/** 每个机器人有几条自动消息；在画布里搭的、到点开始的也算，和“自动消息”里列出来的一致 */
async function countAuto(bots: BotConfig[], canvases: Canvases): Promise<Map<string, BotDoes['auto']>> {
  const owners = ownersOf(bots);
  const rows = await Promise.all(
    owners.flatMap((id) => [storage.listScheduledTasksForUser(id), listNotices(id).catch(() => []), canvases.get(id)!.filter((c) => c.event === 'time')]),
  );
  const counts = new Map<string, BotDoes['auto']>();
  for (const { botId, enabled } of rows.flat()) {
    const { on, all } = counts.get(botId) ?? { on: 0, all: 0 };
    counts.set(botId, { on: on + Number(enabled), all: all + 1 });
  }
  return counts;
}

/** 有哪个群开着，就算开着 */
async function groupCardsOn(bot: BotConfig): Promise<Card[]> {
  const { shared, own } = await listGroupSettings(bot.id);
  return CARDS.filter((card) => hasCard(bot.platform, card) && [shared, ...own.map((x) => x.settings)].some((s) => s[card].enabled));
}

/** “我的机器人”列表 */
export async function listBotItems(bots: BotConfig[], locale: string): Promise<BotListItem[]> {
  const now = Date.now();
  const canvases: Canvases = new Map(await Promise.all(ownersOf(bots).map(async (id) => [id, await listOwnerCanvases(id)] as const)));
  const [replying, auto] = await Promise.all([botsWithReplies(bots, canvases), countAuto(bots, canvases)]);
  return Promise.all(
    bots.map(async (bot) => {
      const [stats, failure, settings, threads, groups] = await Promise.all([
        getBotStats(bot.id, now - STATS_DAYS * DAY_MS).catch(() => null),
        getLastFailure(bot.id).catch(() => null),
        // 还没执行数据库迁移时没有这张表
        getBotSettings(bot.id).catch(() => null),
        listThreads(bot, '', locale).catch(() => []),
        groupCardsOn(bot),
      ]);
      const slots = stats?.slots ?? [];
      const count = (days: number): Counts => {
        const recent = slots.filter((s) => s.at >= now - days * DAY_MS);
        const sum = (key: keyof Counts) => recent.reduce((n, s) => n + s[key], 0);
        return { received: sum('received'), replied: sum('replied'), failed: sum('failed') };
      };
      const received = slots.reduce((sum, s) => sum + s.received, 0);
      const reached = ['telegram', 'web'].includes(bot.platform) || (await isBotReached(bot.id, bot.platform === 'wechat_claw' ? 0 : received));
      const does: BotDoes = {
        reply: replying.on.has(bot.id) ? 'on' : replying.stopped.has(bot.id) ? 'stopped' : 'none',
        groups,
        cleanupTrial: groups.includes('cleanup') && (await listCommunities(bot.id).catch(() => [])).every((x) => x.liveAt === null),
        auto: auto.get(bot.id) ?? { on: 0, all: 0 },
        assistant: Boolean(settings?.uses.includes('self')) && canAssist(bot.platform),
      };
      // 只用来管群或发通知的，没设置怎么回答也是好的
      const working = does.reply === 'on' || groups.length > 0 || does.auto.on > 0 || does.assistant;
      const ready = bot.planPausedAt ? 'plan' : !bot.enabled || settings?.paused ? 'off' : working ? 'on' : does.reply === 'stopped' ? 'stopped' : 'silent';
      return {
        id: bot.id,
        platform: bot.platform,
        name: bot.name,
        state: ready === 'plan' || reached ? ready : 'address',
        ready,
        does,
        enabled: bot.enabled,
        day: count(1),
        week: count(7),
        waiting: threads.filter((x) => x.waiting),
        recent: threads.filter((x) => !x.waiting).slice(0, RECENT),
        quiet: threads.length === 0 && received === 0,
        failure,
      } satisfies BotListItem;
    }),
  );
}
