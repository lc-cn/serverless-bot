import { NextRequest, NextResponse } from 'next/server';
import { LineBot } from '@/adapters/line/bot';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { MAX_TARGETS } from '@/lib/notices/target-rules';

/** LINE 按收到的人数扣条数：往选中的群发一次要用几条，这个月还剩几条 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) {
  const { error, bot } = await apiRequireBotAccess((await params).bot_id, 'read');
  if (error) return error;
  // 编号会放进请求 LINE 的网址里，只认 LINE 的写法
  const groups = [...new Set(request.nextUrl.searchParams.getAll('group'))].slice(0, MAX_TARGETS);
  if (bot!.platform !== 'line' || groups.some((id) => !/^[CR][0-9a-f]{32}$/.test(id))) return NextResponse.json({ error: 'Not supported' }, { status: 400 });
  return NextResponse.json(await new LineBot(bot!).pushCost(groups));
}
