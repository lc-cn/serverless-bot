import type { Bot } from '@/core/bot';
import { TriggerScopeChecker } from '@/core/flow/trigger-scope-checker';
import { loadCanvasFlows } from '@/lib/canvas/store';
import { storage } from '@/lib/persistence';
import type { BotConfig, MessageEvent } from '@/types';
import { listThreads, type ChatThread } from '@/lib/chat/threads';
import { isBotPaused } from './bot-settings';
import { getBotStats, STATS_DAYS, type BotCounts } from './bot-stats';
import { getLastFailure, type BotFailure } from './failure-alert';
import { isBotReached } from './webhook-seen';

const DAY_MS = 24 * 60 * 60 * 1000;
const WAITING_MS = 7 * DAY_MS;

/** off 暂停了自动回复；address 平台那边还没填地址；silent 开着但没有设置回复 */
export type BotState = 'on' | 'off' | 'address' | 'silent';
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
  /** 最近一个会话 */
  latest: ChatThread | null;
  failure: BotFailure | null;
};

/** 归属用户启用的消息流程里，会作用于哪些机器人 */
async function botsWithReplies(bots: BotConfig[]): Promise<Set<string>> {
  const owners = [...new Set(bots.flatMap((b) => b.ownerId ?? []))];
  const loaded = new Map(
    await Promise.all(
      owners.map(async (id) => {
        const [flows, triggers, canvases] = await Promise.all([
          storage.listFlowsForUser(id, 'message'),
          storage.listTriggersForUser(id, 'message'),
          loadCanvasFlows(id),
        ]);
        const used = new Set(flows.filter((f) => f.enabled).flatMap((f) => f.triggerIds));
        return [
          id,
          [...triggers.filter((t) => t.enabled && used.has(t.id)), ...canvases.triggers.filter((t) => t.eventType === 'message')],
        ] as const;
      }),
    ),
  );
  return new Set(
    bots
      .filter((bot) =>
        // 没有归属的机器人执行全局流程，这里不判断
        !bot.ownerId ||
        loaded.get(bot.ownerId)!.some((trigger) =>
          (['private', 'group'] as const).some((subType) =>
            TriggerScopeChecker.passes(
              { type: 'message', subType, platform: bot.platform, botId: bot.id } as MessageEvent,
              bot as unknown as Bot,
              trigger.scope,
            ),
          ),
        ),
      )
      .map((b) => b.id),
  );
}

/** “我的机器人”列表 */
export async function listBotItems(bots: BotConfig[]): Promise<BotListItem[]> {
  const now = Date.now();
  const replying = await botsWithReplies(bots);
  return Promise.all(
    bots.map(async (bot) => {
      const [stats, failure, paused, threads] = await Promise.all([
        getBotStats(bot.id, now - STATS_DAYS * DAY_MS).catch(() => null),
        getLastFailure(bot.id).catch(() => null),
        isBotPaused(bot.id),
        listThreads(bot).catch(() => []),
      ]);
      const slots = stats?.slots ?? [];
      const count = (days: number): Counts => {
        const recent = slots.filter((s) => s.at >= now - days * DAY_MS);
        const sum = (key: keyof Counts) => recent.reduce((n, s) => n + s[key], 0);
        return { received: sum('received'), replied: sum('replied'), failed: sum('failed') };
      };
      const received = slots.reduce((sum, s) => sum + s.received, 0);
      const reached = bot.platform === 'telegram' || (await isBotReached(bot.id, received));
      return {
        id: bot.id,
        platform: bot.platform,
        name: bot.name,
        state: !reached ? 'address' : !bot.enabled || paused ? 'off' : replying.has(bot.id) ? 'on' : 'silent',
        enabled: bot.enabled,
        day: count(1),
        week: count(7),
        waiting: threads.filter((x) => x.waiting && x.last.at > now - WAITING_MS),
        latest: threads[0] ?? null,
        failure,
      } satisfies BotListItem;
    }),
  );
}
