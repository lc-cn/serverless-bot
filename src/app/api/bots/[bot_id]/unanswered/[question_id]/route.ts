import { NextRequest, NextResponse } from 'next/server';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { writeAuditLog } from '@/lib/audit';
import { AnswerSchema, answerUnanswered, hideUnanswered, listUnanswered } from '@/lib/bots/unanswered';
import { apiMessage } from '@/lib/i18n/api-message';

type Route = { params: Promise<{ bot_id: string; question_id: string }> };

async function load({ params }: Route) {
  const { bot_id, question_id } = await params;
  const { error, session, bot } = await apiRequireBotAccess(bot_id, 'write');
  if (error) return { error };
  if (!(await listUnanswered(bot!.id)).some((q) => q.id === question_id)) {
    return { error: NextResponse.json({ error: await apiMessage('knowledge.questionMissing') }, { status: 404 }) };
  }
  return { id: question_id, bot: bot!, user: session!.user };
}

/** 补充答案，写进资料 */
export async function POST(request: NextRequest, route: Route) {
  const ctx = await load(route);
  if (ctx.error) return ctx.error;
  const parsed = AnswerSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: await apiMessage('knowledge.answerInvalid') }, { status: 400 });
  const name = await apiMessage('knowledge.answersName');
  if (!(await answerUnanswered(ctx.bot.id, ctx.id, parsed.data, name))) {
    return NextResponse.json({ error: await apiMessage('knowledge.full') }, { status: 403 });
  }
  await writeAuditLog({
    actorUserId: ctx.user.id,
    action: 'bot.update',
    entityType: 'bot',
    entityId: ctx.bot.id,
    payload: { source: 'knowledge', updated: name },
    request,
  });
  return NextResponse.json({ success: true });
}

/** 忽略这个问题 */
export async function DELETE(_request: NextRequest, route: Route) {
  const ctx = await load(route);
  if (ctx.error) return ctx.error;
  await hideUnanswered(ctx.bot.id, ctx.id);
  return NextResponse.json({ success: true });
}
