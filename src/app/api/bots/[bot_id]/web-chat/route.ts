import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { writeAuditLog } from '@/lib/audit';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { getBotSettings, updateBotSettings, type BotSettings } from '@/lib/bots/bot-settings';
import { apiMessage } from '@/lib/i18n/api-message';
import { WebChatSchema } from '@/lib/webchat/look';

type Route = { params: Promise<{ bot_id: string }> };
const FormSchema = z.object({ welcome: z.string().trim().max(2000), webChat: WebChatSchema });
export type WebChatForm = z.infer<typeof FormSchema>;
const pick = ({ welcome, webChat }: BotSettings): WebChatForm => ({ welcome, webChat });

export async function GET(_request: NextRequest, { params }: Route) {
  const { error, bot } = await apiRequireBotAccess((await params).bot_id, 'read');
  if (error) return error;
  return NextResponse.json(pick(await getBotSettings(bot!.id)));
}

/** 窗口的外观、信息和欢迎语 */
export async function PUT(request: NextRequest, { params }: Route) {
  const { error, session, bot } = await apiRequireBotAccess((await params).bot_id, 'write');
  if (error) return error;
  const parsed = FormSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success || bot!.platform !== 'web') return NextResponse.json({ error: await apiMessage('botSettingsInvalid') }, { status: 400 });
  const result = await updateBotSettings(bot!.id, (old) => ({ ...old, ...parsed.data }));
  await writeAuditLog({
    actorUserId: session!.user.id,
    action: 'bot.update',
    entityType: 'bot',
    entityId: bot!.id,
    payload: { source: 'web-chat' },
    request,
  });
  return NextResponse.json(pick(result!.settings));
}
