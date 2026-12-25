import type { Bot } from '@/core/bot';
import { TriggerScopeChecker } from '@/core/flow/trigger-scope-checker';
import { loadCanvasFlows } from '@/lib/canvas/store';
import { storage } from '@/lib/persistence';
import type { BotConfig, MessageEvent } from '@/types';
import { getBotStats, STATS_DAYS } from './bot-stats';
import { getLastFailure, type BotFailure } from './failure-alert';
import { isBotReached } from './webhook-seen';

const DAY_MS = 24 * 60 * 60 * 1000;

/** off 没有开启；address 平台那边还没填地址；silent 开着但没有设置回复 */
export type BotState = 'on' | 'off' | 'address' | 'silent';
export type BotListItem = {
  id: string;
  platform: string;
  name: string;
  state: BotState;
  repliedToday: number;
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
      const [stats, failure] = await Promise.all([
        getBotStats(bot.id, now - STATS_DAYS * DAY_MS).catch(() => null),
        getLastFailure(bot.id).catch(() => null),
      ]);
      const slots = stats?.slots ?? [];
      const received = slots.reduce((sum, s) => sum + s.received, 0);
      const reached = bot.platform === 'telegram' || (await isBotReached(bot.id, received));
      return {
        id: bot.id,
        platform: bot.platform,
        name: bot.name,
        state: !reached ? 'address' : !bot.enabled ? 'off' : replying.has(bot.id) ? 'on' : 'silent',
        repliedToday: slots.filter((s) => s.at >= now - DAY_MS).reduce((sum, s) => sum + s.replied, 0),
        failure,
      } satisfies BotListItem;
    }),
  );
}
