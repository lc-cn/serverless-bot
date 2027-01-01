import { NextRequest, NextResponse } from 'next/server';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { hasCard } from '@/lib/groups/cards';
import { summaryReport } from '@/lib/groups/summary';

/** 群聊总结开始了没有、上次怎么样、最近 7 天写好的 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) {
  const { error, bot } = await apiRequireBotAccess((await params).bot_id, 'read');
  if (error) return error;
  if (!hasCard(bot!.platform, 'summary')) return NextResponse.json({ error: 'not found' }, { status: 404 });
  return NextResponse.json(await summaryReport(bot!));
}
