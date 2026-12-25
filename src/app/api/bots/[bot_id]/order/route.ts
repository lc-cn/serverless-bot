import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequireBotAccess, apiRequireWrite } from '@/lib/auth/permissions';
import { updateBotSettings } from '@/lib/bots/bot-settings';
import { apiMessage } from '@/lib/i18n/api-message';

const OrderSchema = z.object({ ids: z.array(z.string().min(1).max(200)).max(500) });

/** 一句话符合好几条时先用哪条 */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) {
  const gate = await apiRequireWrite('flows', 'update');
  if (gate.error) return gate.error;
  const { error, bot } = await apiRequireBotAccess((await params).bot_id, 'write');
  if (error) return error;
  const parsed = OrderSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: await apiMessage('botSettingsInvalid') }, { status: 400 });
  const ids = [...new Set(parsed.data.ids)];
  await updateBotSettings(bot!.id, (old) => ({ ...old, replyOrder: ids }));
  return NextResponse.json({ ids });
}
