import { NextRequest, NextResponse } from 'next/server';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { listThreads } from '@/lib/chat/threads';

/** 会话列表：最后一句、是不是在等回复、有没有人接手；q 按名字和说过的话查 */
export async function GET(req: NextRequest) {
  const botId = req.nextUrl.searchParams.get('bot_id');
  if (!botId) return NextResponse.json({ error: 'bot_id required' }, { status: 400 });
  const { error, bot } = await apiRequireBotAccess(botId, 'read');
  if (error) return error;
  return NextResponse.json({ threads: await listThreads(bot!, req.nextUrl.searchParams.get('q')?.trim().slice(0, 100)) });
}
