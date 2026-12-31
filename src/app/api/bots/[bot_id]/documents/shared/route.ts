import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { writeAuditLog } from '@/lib/audit';
import { listSources, shareDocuments } from '@/lib/bots/shared-documents';
import { apiMessage } from '@/lib/i18n/api-message';

const Body = z.object({ from: z.string().min(1).max(100), on: z.boolean() });

/** 开始或不再参考自己另一个机器人的资料 */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) {
  const { error, session, bot } = await apiRequireBotAccess((await params).bot_id, 'write');
  if (error) return error;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  const source = parsed.success ? (await listSources(bot!)).find((x) => x.id === parsed.data.from) : undefined;
  if (!parsed.success || !source) return NextResponse.json({ error: await apiMessage('copySetup.missing') }, { status: 404 });
  await shareDocuments(bot!.id, source.id, parsed.data.on);
  await writeAuditLog({
    actorUserId: session!.user.id,
    action: 'bot.update',
    entityType: 'bot',
    entityId: bot!.id,
    payload: { source: 'knowledge', [parsed.data.on ? 'shares' : 'stopsSharing']: source.id },
    request,
  });
  return NextResponse.json({ sources: await listSources(bot!) });
}
