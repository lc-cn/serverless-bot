import { NextRequest, NextResponse } from 'next/server';
import { adapterRegistry } from '@/core';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { BotSettingsSchema } from '@/lib/bots/bot-settings';
import { withoutCheck } from '@/lib/groups/outgoing';
import { sendHook, targetOf } from '@/lib/bots/owner-notice';
import { canPush } from '@/lib/bots/platform-abilities';
import { apiMessage } from '@/lib/i18n/api-message';
import { allowBotAction } from '@/lib/security/rate-limit';
import '@/adapters';

const Body = BotSettingsSchema.pick({ notifyTo: true, notifyUrl: true });

/** 照还没保存的设置发一条提醒试试 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) {
  const { error, bot } = await apiRequireBotAccess((await params).bot_id, 'write');
  if (error) return error;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: await apiMessage('notify.badAddress') }, { status: 400 });
  if (!(await allowBotAction(bot!.ownerId || 'global'))) return NextResponse.json({ error: await apiMessage('tooManyRequests') }, { status: 429 });
  const { notifyTo, notifyUrl } = parsed.data;
  const text = await apiMessage('notify.test', { bot: bot!.name });
  try {
    if (notifyTo && canPush(bot!.platform)) {
      const adapter = adapterRegistry.get(bot!.platform);
      const sent = await withoutCheck(() => adapter!.getOrCreateBot(bot!).sendMessage(targetOf(notifyTo), [{ type: 'text', data: { text } }]));
      if (!sent.success) throw new Error(sent.error || 'send failed');
    }
    if (notifyUrl) await sendHook(notifyUrl, text);
  } catch (e) {
    return NextResponse.json({ error: await apiMessage('notify.failed', { reason: (e instanceof Error ? e.message : String(e)).slice(0, 200) }) }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}
