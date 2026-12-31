import { NextRequest, NextResponse } from 'next/server';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { writeAuditLog } from '@/lib/audit';
import { DocumentSchema, KNOWLEDGE_LIMITS, listDocuments, saveDocument } from '@/lib/bots/knowledge';
import { listSources } from '@/lib/bots/shared-documents';
import { apiMessage } from '@/lib/i18n/api-message';

type Route = { params: Promise<{ bot_id: string }> };

export async function GET(_request: NextRequest, { params }: Route) {
  const { error, bot } = await apiRequireBotAccess((await params).bot_id, 'read');
  if (error) return error;
  const [documents, sources] = await Promise.all([listDocuments(bot!.id), listSources(bot!)]);
  return NextResponse.json({ documents, limits: KNOWLEDGE_LIMITS, sources });
}

export async function POST(request: NextRequest, { params }: Route) {
  const { error, session, bot } = await apiRequireBotAccess((await params).bot_id, 'write');
  if (error) return error;
  const parsed = DocumentSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: await apiMessage('knowledge.invalid') }, { status: 400 });
  if (!(await saveDocument(bot!.id, parsed.data))) {
    return NextResponse.json({ error: await apiMessage('knowledge.full') }, { status: 403 });
  }
  await writeAuditLog({
    actorUserId: session!.user.id,
    action: 'bot.update',
    entityType: 'bot',
    entityId: bot!.id,
    payload: { source: 'knowledge', added: parsed.data.name },
    request,
  });
  return NextResponse.json({ success: true });
}
