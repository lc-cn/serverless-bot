import { NextRequest, NextResponse } from 'next/server';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { writeAuditLog } from '@/lib/audit';
import { AnswerSchema, teachAnswer } from '@/lib/bots/unanswered';
import { apiMessage } from '@/lib/i18n/api-message';

/** 在会话里改正 AI 的回答，或把自己回的话记下来：写进资料，下次照着答 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) {
  const { error, session, bot } = await apiRequireBotAccess((await params).bot_id, 'write');
  if (error) return error;
  const parsed = AnswerSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: await apiMessage('knowledge.answerInvalid') }, { status: 400 });
  const name = await apiMessage('knowledge.answersName');
  if (!(await teachAnswer(bot!.id, parsed.data, name))) {
    return NextResponse.json({ error: await apiMessage('knowledge.full') }, { status: 403 });
  }
  await writeAuditLog({
    actorUserId: session!.user.id,
    action: 'bot.update',
    entityType: 'bot',
    entityId: bot!.id,
    payload: { source: 'knowledge', updated: name },
    request,
  });
  return NextResponse.json({ success: true });
}
