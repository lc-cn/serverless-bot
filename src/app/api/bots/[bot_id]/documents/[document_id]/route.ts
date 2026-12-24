import { NextRequest, NextResponse } from 'next/server';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { writeAuditLog } from '@/lib/audit';
import { deleteDocument, DocumentSchema, getDocument, saveDocument } from '@/lib/bots/knowledge';
import { apiMessage } from '@/lib/i18n/api-message';

type Route = { params: Promise<{ bot_id: string; document_id: string }> };

async function load({ params }: Route, level: 'read' | 'write') {
  const { bot_id, document_id } = await params;
  const { error, session, bot } = await apiRequireBotAccess(bot_id, level);
  if (error) return { error };
  const document = await getDocument(bot!.id, document_id);
  if (!document) return { error: NextResponse.json({ error: await apiMessage('knowledge.missing') }, { status: 404 }) };
  return { document, bot: bot!, user: session!.user };
}

export async function GET(_request: NextRequest, route: Route) {
  const ctx = await load(route, 'read');
  if (ctx.error) return ctx.error;
  return NextResponse.json({ document: ctx.document });
}

export async function PUT(request: NextRequest, route: Route) {
  const ctx = await load(route, 'write');
  if (ctx.error) return ctx.error;
  const parsed = DocumentSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: await apiMessage('knowledge.invalid') }, { status: 400 });
  if (!(await saveDocument(ctx.bot.id, parsed.data, ctx.document.id))) {
    return NextResponse.json({ error: await apiMessage('knowledge.full') }, { status: 403 });
  }
  await audit(request, ctx, 'updated');
  return NextResponse.json({ success: true });
}

export async function DELETE(request: NextRequest, route: Route) {
  const ctx = await load(route, 'write');
  if (ctx.error) return ctx.error;
  await deleteDocument(ctx.bot.id, ctx.document.id);
  await audit(request, ctx, 'deleted');
  return NextResponse.json({ success: true });
}

function audit(
  request: NextRequest,
  ctx: { document: { name: string }; bot: { id: string }; user: { id: string } },
  change: 'updated' | 'deleted',
) {
  return writeAuditLog({
    actorUserId: ctx.user.id,
    action: 'bot.update',
    entityType: 'bot',
    entityId: ctx.bot.id,
    payload: { source: 'knowledge', [change]: ctx.document.name },
    request,
  });
}
