import { getEventLogs } from '@/lib/kv/kv-logs';
import { keyOfPeer, lookOfPeers } from '@/lib/chat/peer-name';
import { listOwnerCanvases } from '@/lib/canvas/store';
import { storage } from '@/lib/persistence';
import type { WaitingReason } from '@/lib/chat/waiting';
import type { BotConfig } from '@/types';

export type RunLogEntry = {
  id: string;
  botId: string;
  botName: string;
  type: string;
  timestamp: number;
  sender?: string;
  senderName?: string;
  /** 在哪个会话里 */
  peer?: { type: 'group' | 'contact'; id: string };
  text?: string;
  /** 没有交给流程：主人暂停了自动回复，正在人工接手，发送欢迎语，或对方的 AI 次数用完 */
  handledBy?: 'group' | 'off' | 'paused' | 'welcome' | 'limited' | 'passed' | 'merged' | 'optout';
  /** 要主人来回的原因 */
  needs?: WaitingReason;
  /** 只列匹配到的流程；为空表示没有流程处理这条消息 */
  runs: { flowId: string; name: string | null; error?: string; duration: number }[];
};

type FlowSummary = { flowId: string; matched: boolean; error?: string; duration: number };

/** 机器人最近收到的事件和处理结果，新的在前 */
export async function getRunLog(
  bots: Pick<BotConfig, 'id' | 'name' | 'platform' | 'ownerId'>[],
  limit: number,
): Promise<RunLogEntry[]> {
  const owners = [...new Set(bots.map((b) => b.ownerId))];
  const [logs, flows, canvases] = await Promise.all([
    Promise.all(bots.map((bot) => getEventLogs(bot.platform, bot.id, limit))),
    Promise.all(owners.map((id) => storage.getFlowsForWebhookBot(id))),
    Promise.all(owners.map((id) => (id ? listOwnerCanvases(id) : []))),
  ]);
  const names = new Map([...flows.flat(), ...canvases.flat()].map((f) => [f.id, f.name]));

  // 每条都带着当时的名字；没有名字的用现在知道的，或代称
  const looks = await Promise.all(
    bots.map((bot, i) =>
      lookOfPeers(bot, logs[i].flatMap((entry) => (entry.sender?.userId && !entry.sender.name ? [{ type: 'contact' as const, id: entry.sender.userId }] : []))),
    ),
  );

  return logs
    .flatMap((entries, i) =>
      entries.map((entry) => {
        const summary = entry.summary as { text?: string; handledBy?: RunLogEntry['handledBy']; needs?: WaitingReason; flowResults?: FlowSummary[] } | undefined;
        return {
          id: entry.id,
          botId: bots[i].id,
          botName: bots[i].name,
          type: entry.type,
          timestamp: entry.timestamp,
          sender: entry.sender?.userId,
          senderName: entry.sender?.name || (entry.sender?.userId && looks[i].get(keyOfPeer({ type: 'contact', id: entry.sender.userId }))?.name) || undefined,
          peer: entry.groupId
            ? { type: 'group' as const, id: String(entry.groupId) }
            : entry.sender?.userId
              ? { type: 'contact' as const, id: entry.sender.userId }
              : undefined,
          text: summary?.text,
          handledBy: summary?.handledBy,
          needs: summary?.needs,
          runs: (summary?.flowResults ?? [])
            .filter((r) => r.matched)
            .map(({ flowId, error, duration }) => ({
              flowId,
              name: names.get(flowId) ?? null,
              error,
              duration,
            })),
        };
      }),
    )
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, limit);
}
