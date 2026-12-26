import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequireBotAccess, apiRequireChatAccess, userCanAccessBot } from '@/lib/auth/permissions';
import { findBrain } from '@/lib/customers/assistant';
import { addPhrases, listPhrases, PhraseSchema } from '@/lib/customers/phrases';
import { canPush } from '@/lib/chat/kept-replies';
import { apiMessage } from '@/lib/i18n/api-message';

type Route = { params: Promise<{ bot_id: string }> };

const Body = z.object({ phrases: z.array(PhraseSchema).min(1).max(20) });

export async function GET(_request: NextRequest, { params }: Route) {
  const { error, bot, session } = await apiRequireChatAccess((await params).bot_id, 'read');
  if (error) return error;
  const [phrases, brain, push] = await Promise.all([listPhrases(bot!.id), findBrain(bot!).catch(() => null), canPush(bot!)]);
  // 没有可用的 AI 时，页面不显示“帮我拟一条”
  return NextResponse.json({ phrases, canAskAi: brain !== null, canPush: push, canManage: userCanAccessBot(session!, bot) });
}

export async function POST(request: NextRequest, { params }: Route) {
  const { error, bot } = await apiRequireBotAccess((await params).bot_id, 'write');
  if (error) return error;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: await apiMessage('phrase.invalid') }, { status: 400 });
  if (!(await addPhrases(bot!.id, parsed.data.phrases))) return NextResponse.json({ error: await apiMessage('phrase.full') }, { status: 403 });
  return NextResponse.json({ phrases: await listPhrases(bot!.id) });
}
