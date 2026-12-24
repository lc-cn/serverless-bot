import { NextRequest, NextResponse } from 'next/server';
import { listReplyModels } from '@/lib/bots/reply-options';
import { apiRequireBotAccess, apiRequirePermission, apiRequireWrite } from '@/lib/auth/permissions';
import { writeAuditLog } from '@/lib/audit';
import {
  AutoReplyUpdateSchema,
  deleteAutoReply,
  findAutoReply,
  findCatchAllFlows,
  pickPriority,
  updateAutoReply,
} from '@/lib/bots/auto-reply';
import { apiMessage } from '@/lib/i18n/api-message';
import { hasPermission, storage } from '@/lib/persistence';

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
  const { user, bot, parts, shared } = ctx;

  const parsed = AutoReplyUpdateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(400, 'quickStart.invalid');
  const change = parsed.data;

  if (change.prompt !== undefined || change.modelId !== undefined) {
    const gate = await apiRequirePermission('agents:manage');
    if (gate.error) return gate.error;
    if (shared) return fail(400, 'autoReply.sharedAgent');
    if (change.modelId) {
      const models = await listReplyModels(user.id);
      if (!models.some((m) => m.id === change.modelId)) return fail(400, 'quickStart.modelMissing');
    }
  }

  // 改成（或重新启用）回复所有消息时，不能和已有的重复；关键词和范围变了，运行顺序也要重排
  const wasAll = parts.trigger.match.type === 'always';
  const keyword = change.keyword ?? (wasAll ? '' : parts.trigger.match.pattern);
  const scopeChanged = wasAll !== !keyword;
  let priority: number | null = null;
  if (scopeChanged || (change.enabled && !parts.flow.enabled)) {
    const flows = (await storage.listFlowsForUser(user.id, 'message')).filter((f) => f.id !== parts.flow.id);
    const catchAll = await findCatchAllFlows(bot, flows);
    if (!keyword && catchAll.length > 0) return fail(409, 'quickStart.catchAllExists', { name: catchAll[0].name });
    if (scopeChanged) priority = pickPriority(keyword, flows, catchAll, parts.flow.createdAt);
  }

  await updateAutoReply(bot, parts, change, priority);
  await writeAuditLog({
    actorUserId: user.id,
    action: 'flow.update',
    entityType: 'flow',
    entityId: parts.flow.id,
    payload: { source: 'auto-reply', fields: Object.keys(change) },
    request,
  });
  return NextResponse.json({ success: true });
}

export async function DELETE(request: NextRequest, route: Route) {
  const ctx = await load(route, 'delete');
  if (ctx.error) return ctx.error;
  const { user, parts, shared } = ctx;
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
