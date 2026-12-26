import { PAUSE_FOR_HUMAN_MS, getChatPausedUntil, pauseChat } from '@/lib/bots/bot-settings';
import { resolveChatMemoryPeer } from '@/lib/chat/chat-memory-peer';
import { forgetCalled, rememberCalled } from '@/lib/chat/call-owner';
import { markWaiting } from '@/lib/chat/waiting';
import type { FlowAction } from '@/types';
import type { JobContext } from '../types';
import { executeSendMessage } from './messaging';

/** 叫主人来回：会话标成“等你回复”，机器人在这个会话里先不说话。填了 target 时把原话发给他 */
export async function executeAskHuman(action: FlowAction, context: JobContext): Promise<unknown> {
  const { event, bot } = context;
  const peer = event.platform === 'sandbox' ? null : resolveChatMemoryPeer(event);
  if (peer) {
    await markWaiting(peer.botId, peer, 'human');
    const until = Date.now() + PAUSE_FOR_HUMAN_MS;
    // 群里还有别人在聊，不让机器人停下
    if (peer.peerType === 'contact' && ((await getChatPausedUntil(peer.botId, peer)) ?? 0) < until) {
      await pauseChat(peer.botId, peer, until);
      const to = action.config.target as { type: 'private' | 'group'; id: string } | undefined;
      await (to?.id ? rememberCalled(peer.botId, peer, to) : forgetCalled(peer.botId, peer));
    }
  }
  if (action.config.target) await executeSendMessage(action, context);
  return { type: 'ask_human', botId: bot.id, needs: 'human' };
}
