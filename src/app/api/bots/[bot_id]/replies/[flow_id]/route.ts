import { NextRequest, NextResponse } from 'next/server';
import { listReplyModels } from '@/lib/bots/reply-options';
import { apiRequireBotAccess, apiRequirePermission, apiRequireWrite } from '@/lib/auth/permissions';
import { writeAuditLog } from '@/lib/audit';
import {
  AutoReplyUpdateSchema,
  createModel,
  deleteAutoReply,
  findAutoReply,
  findCatchAllFlows,
  pickPriority,
  tryModel,
  updateAutoReply,
} from '@/lib/bots/auto-reply';
import { updateBotSettings } from '@/lib/bots/bot-settings';
import { apiMessage } from '@/lib/i18n/api-message';
import { hasPermission, storage } from '@/lib/persistence';
import { allowAiRequest } from '@/lib/security/rate-limit';

type Route = { params: Promise<{ bot_id: string; flow_id: string }> };

async function fail(status: number, key: string, values?: Record<string, string>) {
  return NextResponse.json({ error: await apiMessage(key, values) }, { status });
}

async function load({ params }: Route, action: 'update' | 'delete') {
  const { bot_id, flow_id } = await params;
  const { error, session } = await apiRequireWrite('flows', action);
  if (error) return { error };
  const access = await apiRequireBotAccess(bot_id, 'write');
  if (access.error) return { error: access.error };
  const bot = access.bot!;
  if (bot.ownerId !== session!.user.id) return { error: await fail(400, 'quickStart.notOwner') };
  const found = await findAutoReply(bot, flow_id);
  if (!found) return { error: await fail(404, 'autoReply.missing') };
  return { user: session!.user, bot, ...found };
}

export async function PATCH(request: NextRequest, route: Route) {
  const ctx = await load(route, 'update');
  if (ctx.error) return ctx.error;
  const { user, bot, flow, parts, shared } = ctx;

  const parsed = AutoReplyUpdateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(400, 'quickStart.invalid');
  const { connection, ...change } = parsed.data;
  const audit = () =>
    writeAuditLog({
      actorUserId: user.id,
      action: 'flow.update',
      entityType: 'flow',
      entityId: flow.id,
      payload: { source: 'auto-reply', fields: Object.keys(change) },
      request,
    });

  if (!parts) {
    // 结构复杂的流程在这里只能开关
    if (change.enabled === undefined || Object.keys(parsed.data).length > 1) return fail(400, 'quickStart.invalid');
    await storage.updateFlow({ ...flow, enabled: change.enabled });
    await audit();
    return NextResponse.json({ success: true });
  }

  if (change.prompt !== undefined || change.modelId !== undefined || connection) {
    const gate = await apiRequirePermission('agents:manage');
    if (gate.error) return gate.error;
    if (shared) return fail(400, 'autoReply.sharedAgent');
    if (change.modelId) {
      const models = await listReplyModels(user.id);
      if (!models.some((m) => m.id === change.modelId)) return fail(400, 'quickStart.modelMissing');
    }
  }

  // 改成（或重新启用）回复所有消息时，不能和已有的重复；关键词和范围变了，运行顺序也要重排
  const words = change.words ?? parts.words;
  const where = change.where ?? parts.where;
  const all = words.length === 0;
  const scopeChanged = all !== (parts.words.length === 0) || (all && where !== parts.where);
  let priority: number | null = null;
  if (scopeChanged || (change.enabled && !flow.enabled)) {
    const flows = (await storage.listFlowsForUser(user.id, 'message')).filter((f) => f.id !== flow.id);
    const catchAll = await findCatchAllFlows(bot, flows);
    const same = all && (change.enabled ?? flow.enabled) ? catchAll.find((c) => c.where === where) : undefined;
    if (same) return fail(409, 'quickStart.catchAllExists', { name: same.flow.name });
    if (scopeChanged) priority = pickPriority({ words, where }, flows, catchAll, flow.createdAt);
  }
  /** 变成平时的回答后不在排先后的列表里，原来的位置要让出来 */
  const leavesOrder = scopeChanged && all && where === 'all';

  const undo: (() => Promise<unknown>)[] = [];
  const { agent } = parts;
  if (connection && agent) {
    if (!(await allowAiRequest(user.id))) return fail(429, 'tooManyRequests');
    try {
      await tryModel(connection);
    } catch (e) {
      return fail(400, 'quickStart.modelFailed', { reason: e instanceof Error ? e.message : String(e) });
    }
  }
  try {
    if (connection && agent) {
      change.modelId = await createModel(user.id, connection, undo);
      // 新模型删掉之前，先让 AI 换回原来的
      undo.push(() => updateAutoReply(bot, parts, { modelId: agent.configuredModelId ?? undefined, prompt: agent.presetSystemPrompt ?? '' }, null));
    }
    await updateAutoReply(bot, parts, change, priority);
  } catch (e) {
    console.error('[auto-reply] update failed', e);
    for (const step of undo.reverse()) await step().catch((err) => console.error('[auto-reply] rollback failed', err));
    return fail(500, 'quickStart.failed');
  }
  await audit();
  if (leavesOrder) {
    await updateBotSettings(bot.id, (now) =>
      now.replyOrder.includes(flow.id) ? { ...now, replyOrder: now.replyOrder.filter((id) => id !== flow.id) } : null,
    ).catch((e) => console.warn('[auto-reply] place in order not cleared', e));
  }
  return NextResponse.json({ success: true });
}

export async function DELETE(request: NextRequest, route: Route) {
  const ctx = await load(route, 'delete');
  if (ctx.error) return ctx.error;
  const { user, parts, shared } = ctx;
  if (!parts) return fail(400, 'quickStart.invalid');
  await deleteAutoReply(parts, shared || !hasPermission(user.permissions || [], ['agents:manage']));
  await writeAuditLog({
    actorUserId: user.id,
    action: 'flow.delete',
    entityType: 'flow',
    entityId: parts.flow.id,
    payload: { name: parts.flow.name, source: 'auto-reply' },
    request,
  });
  return NextResponse.json({ success: true });
}
