import { keepDbConnected } from '@/lib/database/keep-connected';
import { NextRequest, NextResponse } from 'next/server';
import { adapterRegistry } from '@/core';
import { apiRequireChatAccess } from '@/lib/auth/permissions';
import { claimChat, listTeam } from '@/lib/bots/members';
import { sendAsOwner } from '@/lib/chat/answer-from-app';
import { OWNER_MESSAGE } from '@/lib/chat/owner-message';
import { apiMessage } from '@/lib/i18n/api-message';
import type { ChatMessage } from '@/lib/persistence';
import { allowBotAction } from '@/lib/security/rate-limit';
import { inBackground } from '@/lib/shared/in-background';
import { trackOneTrackServerEvent } from '@/lib/analytics/onetrack';

import '@/adapters';
import { isBotOn, whyOff } from '@/lib/bots/is-bot-on';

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

    const { error, bot: botConfig, session } = await apiRequireChatAccess(String(body.bot_id), 'write', { peerType, peerId });
    if (error) return error;
    keepDbConnected();
    const adapter = adapterRegistry.get(botConfig!.platform);
    if (!adapter || !isBotOn(botConfig)) {
      return NextResponse.json({ error: await apiMessage(whyOff(botConfig)) }, { status: 400 });
    }
    const [allowed, team] = await Promise.all([allowBotAction(botConfig!.ownerId || 'global'), listTeam(botConfig!).catch(() => [])]);
    if (!allowed) {
      return NextResponse.json({ error: await apiMessage('tooManyRequests') }, { status: 429 });
    }

    const bot = adapter.getOrCreateBot(botConfig!);
    // 有同事一起回时，记下这句是谁回的
    const by = team.find((m) => m.id === session!.user.id)?.name;
    const { pausedUntil, kept, ...result } = await sendAsOwner(bot, { peerType, peerId }, text, by);
    trackOneTrackServerEvent({
      event: 'chat_interaction',
      userId: session!.user.id,
      platform: 'bot',
      properties: {
        channel: 'owner_manual',
        peer_type: peerType,
        success: Boolean(result.success),
      },
    });
    if (!result.success) {
      return NextResponse.json({ error: await apiMessage('sendFailed', { reason: result.error ?? '' }) }, { status: 502 });
    }

    if (by) inBackground(claimChat(botConfig!, { peerType, peerId }, session!.user.id));

    const message: ChatMessage = {
      id: `${OWNER_MESSAGE}${crypto.randomUUID()}`,
      role: 'bot',
      text,
      timestamp: Date.now(),
      peerId,
      peerType,
      ...(by ? { from: by } : {}),
      ...(kept ? { delivery: 'waiting' } : {}),
    };
    return NextResponse.json({ success: true, message, pausedUntil });
  } catch (error) {
    console.error('Failed to send message', error);
    return NextResponse.json({ error: 'Failed to send message' }, { status: 500 });
  }
}
