import { NextRequest, NextResponse } from 'next/server';
import { getChatStore, type PeerType } from '@/lib/persistence';
import { getChatPausedUntil } from '@/lib/bots/bot-settings';
import { apiRequireChatAccess } from '@/lib/auth/permissions';

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const platform = searchParams.get('platform');
    const botId = searchParams.get('bot_id');
    const peerId = searchParams.get('peer_id');
    const peerType = searchParams.get('peer_type');

    if (!platform || !botId) {
      return NextResponse.json({ error: 'platform and bot_id required' }, { status: 400 });
    }

    const gate = await apiRequireChatAccess(botId, 'read');
    if (gate.error) return gate.error;

    const store = getChatStore();
    const messages = await store.listMessages({ platform, botId, peerId, peerType: peerType as PeerType | null });
    const pausedUntil =
      peerId && (peerType === 'contact' || peerType === 'group')
        ? await getChatPausedUntil(botId, { peerType, peerId }).catch(() => null)
        : null;
    return NextResponse.json({ messages, pausedUntil });
  } catch (error) {
    console.error('Failed to get messages', error);
    return NextResponse.json({ error: 'Failed to get messages' }, { status: 500 });
  }
}
