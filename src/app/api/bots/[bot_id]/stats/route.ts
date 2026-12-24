import { NextRequest, NextResponse } from 'next/server';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { getBotStats, STATS_DAYS } from '@/lib/bots/bot-stats';

const DAY_MS = 24 * 60 * 60 * 1000;

/** since：从什么时间（毫秒）开始统计，由浏览器按当地的零点算好 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) {
  const { error, bot } = await apiRequireBotAccess((await params).bot_id, 'read');
  if (error) return error;
  const earliest = Date.now() - (STATS_DAYS + 1) * DAY_MS;
  const since = Math.max(Number(request.nextUrl.searchParams.get('since')) || 0, earliest);
  return NextResponse.json(await getBotStats(bot!.id, since));
}
