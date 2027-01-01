import { NextRequest, NextResponse } from 'next/server';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { getBotSettings } from '@/lib/bots/bot-settings';
import { groupsOverview } from '@/lib/groups/overview';

/** 群管理页面的全部内容 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) {
  const { error, bot } = await apiRequireBotAccess((await params).bot_id, 'read');
  if (error) return error;
  return NextResponse.json(await groupsOverview(bot!, await getBotSettings(bot!.id)));
}
