import { NextRequest, NextResponse } from 'next/server';
import { apiRequireChatAccess } from '@/lib/auth/permissions';
import { onChatChange } from '@/lib/chat/live';
import { liveStream } from '@/lib/http/live-stream';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 客服页面开着时连着，哪个会话有变化就写一行它的编号 */
export async function GET(req: NextRequest) {
  const botId = req.nextUrl.searchParams.get('bot_id');
  if (!botId) return NextResponse.json({ error: 'bot_id required' }, { status: 400 });
  const { error, session } = await apiRequireChatAccess(botId, 'read');
  if (error) return error;
  return liveStream(req, 'console', [{ key: session!.user.id, max: 12 }], (tell) => onChatChange(botId, tell));
}
