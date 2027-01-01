import { NextRequest, NextResponse } from 'next/server';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { findMembers } from '@/lib/groups/members';
import { apiMessage } from '@/lib/i18n/api-message';
import { allowBotAction } from '@/lib/security/rate-limit';

/** 按名字或编号找群成员 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) {
  const { error, bot } = await apiRequireBotAccess((await params).bot_id, 'read');
  if (error) return error;
  if (!(await allowBotAction(bot!.ownerId || 'global'))) return NextResponse.json({ error: await apiMessage('tooManyRequests') }, { status: 429 });
  const { searchParams } = request.nextUrl;
  const communityId = (searchParams.get('community') ?? '').slice(0, 128);
  const query = (searchParams.get('q') ?? '').slice(0, 100);
  return NextResponse.json({ members: communityId ? await findMembers(bot!, communityId, query) : [] });
}
