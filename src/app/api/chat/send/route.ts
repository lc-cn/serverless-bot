import { NextRequest, NextResponse } from 'next/server';
import { adapterRegistry } from '@/core';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import {
  getChatPausedUntil,
  PAUSE_AFTER_MANUAL_REPLY_MS,
  pauseChat,
  type ChatPeer,
} from '@/lib/bots/bot-settings';
import { OWNER_MESSAGE } from '@/lib/chat/owner-message';
import { clearWaiting } from '@/lib/chat/waiting';
import { recordBotMessage } from '@/lib/chat/record-history';
import { apiMessage } from '@/lib/i18n/api-message';
import type { ChatMessage } from '@/lib/persistence';
import { allowBotAction } from '@/lib/security/rate-limit';
import type { Message, SendTarget } from '@/types';

import '@/adapters';

/** 人工回复私聊后，自动回复先停一会儿，避免两边同时答。群里还有别人，不自动停 */
async function holdAutoReply(botId: string, peer: ChatPeer): Promise<number | null> {
  try {
    const current = await getChatPausedUntil(botId, peer);
    const until = Date.now() + PAUSE_AFTER_MANUAL_REPLY_MS;
    if (peer.peerType === 'group' || (current && current > until)) return current;
    await pauseChat(botId, peer, until);
    return until;
  } catch (e) {
    console.warn('[Chat] pause auto reply failed', e);
    return null;
  }
}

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
    await recordBotMessage(bot, { peerType, peerId }, content, true);
    await clearWaiting(bot.id, { peerType, peerId });
    const pausedUntil = await holdAutoReply(bot.id, { peerType, peerId });

    const message: ChatMessage = {
      id: `${OWNER_MESSAGE}${crypto.randomUUID()}`,
      role: 'bot',
      text,
      timestamp: Date.now(),
      peerId,
      peerType,
    };
    return NextResponse.json({ success: true, message, pausedUntil });
  } catch (error) {
    console.error('Failed to send message', error);
    return NextResponse.json({ error: 'Failed to send message' }, { status: 500 });
  }
}
