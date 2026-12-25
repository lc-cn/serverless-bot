import { NextRequest, NextResponse } from 'next/server';
import { WechatMpBot } from '@/adapters/wechat-mp';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { apiMessage } from '@/lib/i18n/api-message';
import { allowBotAction } from '@/lib/security/rate-limit';

/** 向微信查这个公众号能用哪些功能 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) {
  const { error, bot } = await apiRequireBotAccess((await params).bot_id, 'write');
  if (error) return error;
  if (bot!.platform !== 'wechat_mp') return NextResponse.json({ abilities: null });
  if (!(await allowBotAction(bot!.ownerId || 'global'))) {
    return NextResponse.json({ error: await apiMessage('tooManyRequests') }, { status: 429 });
  }
  return NextResponse.json({ abilities: await new WechatMpBot(bot!).checkAbilities() });
}
