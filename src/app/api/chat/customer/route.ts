import { NextRequest, NextResponse } from 'next/server';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { CustomerChangeSchema, getProfile, listTags, listVisits, saveProfile } from '@/lib/customers/profile';
import { apiMessage } from '@/lib/i18n/api-message';

/** 私聊里这个人的资料，会话页右边显示。备注名、标签和备注只有主人看得到 */
export async function GET(request: NextRequest) {
  const botId = request.nextUrl.searchParams.get('bot_id');
  const peerId = request.nextUrl.searchParams.get('peer_id')?.slice(0, 128);
  if (!botId || !peerId) return NextResponse.json({ error: 'bot_id and peer_id required' }, { status: 400 });
  const { error, bot } = await apiRequireBotAccess(botId, 'read');
  if (error) return error;
  const [profile, tags, visits] = await Promise.all([
    getProfile(bot!.id, peerId),
    listTags(bot!.id),
    listVisits(bot!.platform, bot!.id, peerId),
  ]);
  return NextResponse.json({ profile, knownTags: tags.map((x) => x.tag).slice(0, 50), visits });
}

export async function PATCH(request: NextRequest) {
  const body = await request.json().catch(() => null);
  const change = CustomerChangeSchema.safeParse(body);
  const peerId = String(body?.peer_id ?? '');
  if (!body?.bot_id || !peerId || peerId.length > 128) return NextResponse.json({ error: 'bot_id and peer_id required' }, { status: 400 });
  const { error, bot } = await apiRequireBotAccess(String(body.bot_id), 'write');
  if (error) return error;
  if (!change.success) return NextResponse.json({ error: await apiMessage('customer.tooLong') }, { status: 400 });
  if (!(await saveProfile(bot!.id, peerId, change.data))) return NextResponse.json({ error: await apiMessage('customer.full') }, { status: 403 });
  return NextResponse.json({ profile: await getProfile(bot!.id, peerId) });
}
