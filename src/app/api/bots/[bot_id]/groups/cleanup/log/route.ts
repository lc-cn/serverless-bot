import { NextRequest, NextResponse } from 'next/server';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { readLog } from '@/lib/groups/cleanup-log';

/** 处理违规的记录，新的在前 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) {
  const { error, bot } = await apiRequireBotAccess((await params).bot_id, 'read');
  if (error) return error;
  const { searchParams } = request.nextUrl;
  const before = Number(searchParams.get('before'));
  return NextResponse.json(await readLog(bot!.id, { communityId: searchParams.get('community')?.slice(0, 128) || undefined, before: Number.isSafeInteger(before) && before > 0 ? before : undefined }));
}
