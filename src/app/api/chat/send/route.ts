import { NextRequest, NextResponse } from 'next/server';
import { adapterRegistry } from '@/core';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { recordBotMessage } from '@/lib/chat/record-history';
import { apiMessage } from '@/lib/i18n/api-message';
import type { ChatMessage } from '@/lib/persistence';
import { allowBotAction } from '@/lib/security/rate-limit';
import type { Message, SendTarget } from '@/types';

import '@/adapters';

/** 在控制台里以机器人的身份发一条消息。只发送，不触发流程 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const text = String(body.text ?? '').trim();
    const peerId = String(body.peer_id ?? '');
    const peerType = body.peer_type === 'group' ? 'group' : 'contact';
    if (!body.bot_id || !text || !peerId) {
      return NextResponse.json({ error: 'bot_id, peer_id and text required' }, { status: 400 });
    }

    const { error, bot: botConfig } = await apiRequireBotAccess(String(body.bot_id), 'write');
    if (error) return error;
    const adapter = adapterRegistry.get(botConfig!.platform);
    if (!adapter || !botConfig!.enabled) {
      return NextResponse.json({ error: await apiMessage('botDisabled') }, { status: 400 });
    }
    if (!(await allowBotAction(botConfig!.ownerId || 'global'))) {
      return NextResponse.json({ error: await apiMessage('tooManyRequests') }, { status: 429 });
    }

    const bot = adapter.getOrCreateBot(botConfig!);
    const target: SendTarget =
      peerType === 'group' ? { type: 'group', groupId: peerId } : { type: 'private', userId: peerId };
    const content: Message = [{ type: 'text', data: { text } }];
    const result = await bot.sendMessage(target, content);
    if (!result.success) {
      const reason = result.error ?? '';
      return NextResponse.json({ error: await apiMessage('sendFailed', { reason }) }, { status: 502 });
    }
    await recordBotMessage(bot, { peerType, peerId }, content);

    const message: ChatMessage = {
      id: result.messageId || crypto.randomUUID(),
      role: 'bot',
      text,
      timestamp: Date.now(),
      peerId,
      peerType,
    };
    return NextResponse.json({ success: true, message });
  } catch (error) {
    console.error('Failed to send message', error);
    return NextResponse.json({ error: 'Failed to send message' }, { status: 500 });
  }
}
