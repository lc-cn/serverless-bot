import { NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequireBotAccess, apiRequirePermission, apiRequireWrite } from '@/lib/auth/permissions';
import { getBotSettings, updateBotSettings } from '@/lib/bots/bot-settings';
import { ownerPlace } from '@/lib/bots/owner-place';
import { listReplyModels } from '@/lib/bots/reply-options';
import { apiMessage } from '@/lib/i18n/api-message';
import { receiveEverything } from '@/lib/bots/telegram-connect';
import { SafeRegex } from '@/lib/shared/safe-regex';
import type { BotConfig } from '@/types';
import { findProblems, GraphSchema, startOf, type Graph } from './graph';

export const CanvasInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  enabled: z.boolean(),
  graph: GraphSchema,
});

export async function fail(status: number, key: string, values?: Record<string, string>) {
  return NextResponse.json({ error: await apiMessage(key, values) }, { status });
}

/** 登录、流程权限和机器人归属都核对过才返回 */
export async function requireCanvasBot(botId: string, action: 'create' | 'update' | 'delete') {
  const gate = await apiRequireWrite('flows', action);
  if (gate.error) return { error: gate.error };
  const access = await apiRequireBotAccess(botId, 'write');
  if (access.error) return { error: access.error };
  const user = gate.session!.user;
  // 流程按机器人归属的用户加载，替别人建的不会运行
  if (access.bot!.ownerId !== user.id) return { error: await fail(400, 'quickStart.notOwner') };
  return { user, bot: access.bot! };
}

const patternsOf = (graph: Graph) =>
  graph.nodes.flatMap(({ data: d }) => ((d.kind === 'start' || d.kind === 'check') && d.match === 'regex' ? d.words.slice(0, 1) : d.kind === 'pick' && d.what === 'regex' ? [d.pattern] : []));
/** 引擎支持的写法比浏览器少一些，例如没有前后查找 */
const isSafe = (pattern: string) => {
  try {
    return Boolean(new SafeRegex(pattern, 'i'));
  } catch {
    return false;
  }
};

/** 以前接入的 Telegram 机器人收不到进群申请这些事，开启前让它发过来 */
export async function checkReceiving(bot: BotConfig, graph: Graph): Promise<NextResponse | null> {
  const { event } = startOf(graph).data;
  if (bot.platform !== 'telegram' || !['request', 'added', 'unfollow'].includes(event)) return null;
  return (await receiveEverything(bot)) === 'unknown' ? fail(502, 'canvas.telegramUnreachable') : null;
}

/** 用到 AI 时要有权限；ready 时还要全部填好、模型能用 */
export async function checkGraph(graph: Graph, platform: string, userId: string, ready: boolean): Promise<NextResponse | null> {
  const models = graph.nodes.flatMap(({ data }) => (data.kind === 'ai' ? [data.modelId] : []));
  if (models.length > 0) {
    const gate = await apiRequirePermission('agents:manage');
    if (gate.error) return gate.error;
  }
  if (!ready) return null;
  if (findProblems(graph, platform).length > 0) return fail(400, 'canvas.unfinished');
  if (!patternsOf(graph).every(isSafe)) return fail(400, 'canvas.badPattern');
  const used = models.filter(Boolean);
  if (used.length > 0) {
    const known = new Set((await listReplyModels(userId)).map((m) => m.id));
    if (used.some((id) => !known.has(id))) return fail(400, 'quickStart.modelMissing');
  }
  return null;
}

/** 主人在“叫我来”里选了发给自己，还没设过“有事通知我”：别的事也先告诉同一个人，免得以为都设好了 */
export async function adoptNotify(botId: string, graph: Graph): Promise<void> {
  const to = graph.nodes.map((n) => n.data).find((d) => d.kind === 'human' && d.to.type === 'private' && d.to.id.trim());
  if (to?.kind !== 'human') return;
  try {
    // 连过助手的已经会告诉他
    if (await ownerPlace(botId, await getBotSettings(botId))) return;
    await updateBotSettings(botId, (old) => (old.notifyTo || old.notifyUrl || !old.notifyAuto ? null : { ...old, notifyTo: { ...to.to, id: to.to.id.trim() } }));
  } catch (e) {
    console.warn('[canvas] set notify failed', { botId }, e);
  }
}
