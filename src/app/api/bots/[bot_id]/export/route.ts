import { NextRequest, NextResponse } from 'next/server';
import { writeAuditLog } from '@/lib/audit';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { exportChats } from '@/lib/chat/export';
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
  const parts = exportChats(bot!, request.nextUrl.searchParams.get('timezone') || 'UTC', await getServerApiLocale());
  // 第一段先取出来，数据库连不上时能返回错误，而不是下载到一个坏文件
  const first = await parts.next();
  await writeAuditLog({
    actorUserId: session!.user.id,
    action: 'bot.export_chats',
    entityType: 'bot',
    entityId: bot!.id,
    payload: {},
    request,
  });
  const encoder = new TextEncoder();
  let head: string | undefined = first.value as string;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (head !== undefined) {
        controller.enqueue(encoder.encode(head));
        head = undefined;
        return;
      }
      const { value, done } = await parts.next();
      if (done) controller.close();
      else controller.enqueue(encoder.encode(value));
    },
    async cancel() {
      await parts.return(undefined);
    },
  });
  return new Response(body, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="chats.csv"',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
