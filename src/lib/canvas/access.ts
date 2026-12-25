import { NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequireBotAccess, apiRequirePermission, apiRequireWrite } from '@/lib/auth/permissions';
import { listReplyModels } from '@/lib/bots/reply-options';
import { apiMessage } from '@/lib/i18n/api-message';
import { findProblems, GraphSchema, type Graph } from './graph';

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

/** 用到 AI 时要有权限；ready 时还要全部填好、模型能用 */
export async function checkGraph(graph: Graph, platform: string, userId: string, ready: boolean): Promise<NextResponse | null> {
  const models = graph.nodes.flatMap(({ data }) => (data.kind === 'ai' ? [data.modelId] : []));
  if (models.length > 0) {
    const gate = await apiRequirePermission('agents:manage');
    if (gate.error) return gate.error;
  }
  if (!ready) return null;
  if (findProblems(graph, platform).length > 0) return fail(400, 'canvas.unfinished');
  const used = models.filter(Boolean);
  if (used.length > 0) {
    const known = new Set((await listReplyModels(userId)).map((m) => m.id));
    if (used.some((id) => !known.has(id))) return fail(400, 'quickStart.modelMissing');
  }
  return null;
}
