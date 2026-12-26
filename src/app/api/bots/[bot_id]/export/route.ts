import { NextRequest, NextResponse } from 'next/server';
import { writeAuditLog } from '@/lib/audit';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { exportChats } from '@/lib/chat/export';
import { csvResponse } from '@/lib/http/csv-response';
import { apiMessage } from '@/lib/i18n/api-message';
import { getServerApiLocale } from '@/lib/i18n/server-locale';
import { allowChatExport } from '@/lib/security/rate-limit';

export const maxDuration = 300;

/** 下载全部聊天记录，CSV 格式 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) {
  const { error, session, bot } = await apiRequireBotAccess((await params).bot_id, 'write');
  if (error) return error;
  if (!(await allowChatExport(session!.user.id))) {
    return NextResponse.json({ error: await apiMessage('tooManyRequests') }, { status: 429 });
  }
  const response = await csvResponse(exportChats(bot!, request.nextUrl.searchParams.get('timezone') || 'UTC', await getServerApiLocale()), 'chats.csv');
  await writeAuditLog({
    actorUserId: session!.user.id,
    action: 'bot.export_chats',
    entityType: 'bot',
    entityId: bot!.id,
    payload: {},
    request,
  });
  return response;
}
