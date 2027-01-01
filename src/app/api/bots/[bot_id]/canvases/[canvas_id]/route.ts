import { NextRequest, NextResponse } from 'next/server';
import { writeAuditLog } from '@/lib/audit';
import { adoptNotify, CanvasInputSchema, checkGraph, checkReceiving, fail, requireCanvasBot } from '@/lib/canvas/access';
import { deleteCanvas, getCanvas, updateCanvas } from '@/lib/canvas/store';

type Route = { params: Promise<{ bot_id: string; canvas_id: string }> };

export async function PATCH(request: NextRequest, { params }: Route) {
  const { bot_id, canvas_id } = await params;
  const { error, user, bot } = await requireCanvasBot(bot_id, 'update');
  if (error) return error;
  const parsed = CanvasInputSchema.partial().safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(400, 'canvas.invalid');
  const old = await getCanvas(canvas_id, bot.id);
  if (!old || old.ownerId !== user.id) return fail(404, 'canvas.missing');

  const change = parsed.data;
  // 只是停用时不用检查内容
  if (change.graph || change.enabled) {
    const [graph, enabled] = [change.graph ?? old.graph, change.enabled ?? old.enabled];
    const refused = (await checkGraph(graph, bot.platform, user.id, enabled)) ?? (enabled ? await checkReceiving(bot, graph) : null);
    if (refused) return refused;
  }
  const canvas = await updateCanvas(old, change);
  await writeAuditLog({
    actorUserId: user.id,
    action: 'flow.update',
    entityType: 'flow',
    entityId: canvas.id,
    payload: { name: canvas.name, enabled: canvas.enabled, source: 'canvas' },
    request,
  });
  if (canvas.enabled) await adoptNotify(bot.id, canvas.graph);
  return NextResponse.json({ canvas });
}

export async function DELETE(request: NextRequest, { params }: Route) {
  const { bot_id, canvas_id } = await params;
  const { error, user, bot } = await requireCanvasBot(bot_id, 'delete');
  if (error) return error;
  const old = await getCanvas(canvas_id, bot.id);
  if (!old || old.ownerId !== user.id) return fail(404, 'canvas.missing');
  await deleteCanvas(old.id, user.id);
  await writeAuditLog({
    actorUserId: user.id,
    action: 'flow.delete',
    entityType: 'flow',
    entityId: old.id,
    payload: { name: old.name, source: 'canvas' },
    request,
  });
  return NextResponse.json({ success: true });
}
