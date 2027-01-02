import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { writeAuditLog } from '@/lib/audit';
import { BOT_USES, getBotSettings, updateBotSettings, type BotUse } from '@/lib/bots/bot-settings';
import { isBotOn } from '@/lib/bots/is-bot-on';
import { canAssist } from '@/lib/bots/platform-abilities';
import { apiMessage } from '@/lib/i18n/api-message';

const Body = z.object({ uses: z.array(z.enum(BOT_USES)).max(BOT_USES.length) });

/** 以前选过什么 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) {
  const { error, bot } = await apiRequireBotAccess((await params).bot_id, 'read');
  if (error) return error;
  return NextResponse.json({ uses: (await getBotSettings(bot!.id)).uses, name: bot!.name, on: isBotOn(bot) });
}

/** 机器人拿来做什么 */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) {
  const { error, session, bot } = await apiRequireBotAccess((await params).bot_id, 'write');
  if (error) return error;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: await apiMessage('botSettingsInvalid') }, { status: 400 });
  let uses: BotUse[] = [];
  await updateBotSettings(bot!.id, (old) => {
    // 给不给自己用由主人定，别人改其他几样时不动它；不能主动发消息的平台叫不了人
    const self = bot!.ownerId === session!.user.id ? parsed.data.uses.includes('self') && canAssist(bot!.platform) : old.uses.includes('self');
    // 个人微信只有这一种用法
    uses = bot!.platform === 'wechat_claw' ? ['self'] : BOT_USES.filter((x) => (x === 'self' ? self : parsed.data.uses.includes(x)));
    return { ...old, uses };
  });
  await writeAuditLog({ actorUserId: session!.user.id, action: 'bot.update', entityType: 'bot', entityId: bot!.id, payload: { source: 'uses', uses }, request });
  return NextResponse.json({ uses });
}
