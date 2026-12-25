import type { Bot } from '@/core/bot';
import { TriggerScopeChecker } from '@/core/flow/trigger-scope-checker';
import { listOwnerCanvases, loadCanvasFlows } from '@/lib/canvas/store';
import { storage } from '@/lib/persistence';
import type { BotConfig, MessageEvent, Trigger } from '@/types';
import { listThreads, type ChatThread } from '@/lib/chat/threads';
import { isBotPaused } from './bot-settings';
import { getBotStats, STATS_DAYS, type BotCounts } from './bot-stats';
import { getLastFailure, type BotFailure } from './failure-alert';
import { isBotReached } from './webhook-seen';

/** 首页最多列这么多个会话 */
export const RECENT = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

/** off 暂停了自动回复；address 平台那边还没填地址；silent 还没有设置回复；stopped 设置过但都停用了 */
export type BotState = 'on' | 'off' | 'address' | 'silent' | 'stopped';
type Counts = Pick<BotCounts, 'received' | 'replied' | 'failed'>;
export type BotListItem = {
  id: string;
  platform: string;
  name: string;
  state: BotState;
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
async function botsWithReplies(bots: BotConfig[]): Promise<{ on: Set<string>; stopped: Set<string> }> {
  const owners = [...new Set(bots.flatMap((b) => b.ownerId ?? []))];
  const loaded = new Map(
    await Promise.all(
      owners.map(async (id) => {
        const [flows, triggers, canvases, saved] = await Promise.all([
          storage.listFlowsForUser(id, 'message'),
          storage.listTriggersForUser(id, 'message'),
          loadCanvasFlows(id),
          listOwnerCanvases(id),
        ]);
        const used = new Set(flows.filter((f) => f.enabled).flatMap((f) => f.triggerIds));
        const isOn = (t: Trigger) => t.enabled && used.has(t.id);
        const inFlow = new Set(flows.flatMap((f) => f.triggerIds));
        return [
          id,
          {
            on: [...triggers.filter(isOn), ...canvases.triggers.filter((t) => t.eventType === 'message')],
            stopped: triggers.filter((t) => !isOn(t) && inFlow.has(t.id)),
            canvases: new Set(saved.map((c) => c.botId)),
            // 只欢迎新人、只定时发消息的，也算在工作
            working: new Set(saved.filter((c) => c.enabled && c.event !== 'message').map((c) => c.botId)),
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

/** “我的机器人”列表 */
export async function listBotItems(bots: BotConfig[], locale: string): Promise<BotListItem[]> {
  const now = Date.now();
  const replying = await botsWithReplies(bots);
  return Promise.all(
    bots.map(async (bot) => {
      const [stats, failure, paused, threads] = await Promise.all([
        getBotStats(bot.id, now - STATS_DAYS * DAY_MS).catch(() => null),
        getLastFailure(bot.id).catch(() => null),
        isBotPaused(bot.id),
        listThreads(bot, '', locale).catch(() => []),
      ]);
      const slots = stats?.slots ?? [];
      const count = (days: number): Counts => {
        const recent = slots.filter((s) => s.at >= now - days * DAY_MS);
        const sum = (key: keyof Counts) => recent.reduce((n, s) => n + s[key], 0);
        return { received: sum('received'), replied: sum('replied'), failed: sum('failed') };
      };
      const received = slots.reduce((sum, s) => sum + s.received, 0);
      const reached = ['telegram', 'web'].includes(bot.platform) || (await isBotReached(bot.id, received));
      return {
        id: bot.id,
        platform: bot.platform,
        name: bot.name,
        state: !reached ? 'address' : !bot.enabled || paused ? 'off' : replying.on.has(bot.id) ? 'on' : replying.stopped.has(bot.id) ? 'stopped' : 'silent',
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
