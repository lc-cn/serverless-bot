import { NextRequest, NextResponse } from 'next/server';
import { writeAuditLog } from '@/lib/audit';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { adoptNotify, CanvasInputSchema, checkGraph, checkReceiving, fail, requireCanvasBot } from '@/lib/canvas/access';
import { deleteCanvas, insertCanvas, listBotCanvases, newCanvas } from '@/lib/canvas/store';
import { createWithinLimit } from '@/lib/security/resource-limits';

type Route = { params: Promise<{ bot_id: string }> };

export async function GET(_request: NextRequest, { params }: Route) {
  const { error, bot } = await apiRequireBotAccess((await params).bot_id, 'read');
  if (error) return error;
  return NextResponse.json({ canvases: await listBotCanvases(bot!.id) });
}

export async function POST(request: NextRequest, { params }: Route) {
  const { error, user, bot } = await requireCanvasBot((await params).bot_id, 'create');
  if (error) return error;
  const parsed = CanvasInputSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(400, 'canvas.invalid');
  const refused = (await checkGraph(parsed.data.graph, bot.platform, user.id, parsed.data.enabled)) ?? (parsed.data.enabled ? await checkReceiving(bot, parsed.data.graph) : null);
  if (refused) return refused;

  const canvas = newCanvas({ ...parsed.data, botId: bot.id, ownerId: user.id });
  const limited = await createWithinLimit({
    user,
    resource: 'flows',
    save: () => insertCanvas(canvas),
    undo: () => deleteCanvas(canvas.id, user.id),
  });
  if (limited) return limited;
  await writeAuditLog({
    actorUserId: user.id,
    action: 'flow.create',
    entityType: 'flow',
    entityId: canvas.id,
    payload: { name: canvas.name, enabled: canvas.enabled, source: 'canvas' },
    request,
  });
  if (canvas.enabled) await adoptNotify(bot.id, canvas.graph);
  return NextResponse.json({ canvas });
}
