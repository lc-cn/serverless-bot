import type { Bot } from '@/core/bot';
import { getChatStore } from '@/lib/persistence';
import type { PeerType } from '@/lib/persistence/chat-store';
import type { BotEvent, Message, MessageEvent, SendResult, SendTarget } from '@/types';
import { withoutMarks } from '@/lib/shared/plain-marks';
import { messageText } from './message-text';
import { isFromAi, newBotMessageId, sendAs } from './ai-message';
import { OWNER_MESSAGE } from './owner-message';
import { resolveChatMemoryPeer } from './chat-memory-peer';

const CAP: Record<PeerType, number> = { contact: 500, group: 1000 };

/** 把机器人发出的消息写进聊天记录，失败只记日志，不影响发送结果 */
export async function recordBotMessage(
  bot: Pick<Bot, 'id' | 'platform'>,
  peer: { peerType: PeerType; peerId: string },
  message: Message,
  /** owner：主人在控制台里亲自发的；broadcast：群发 */
  by: 'bot' | 'owner' | 'broadcast' = 'bot',
  /** 有同事一起接待时，是谁回的 */
  name?: string,
): Promise<void> {
  const said = messageText(message);
  // Telegram 会把这些符号显示成加粗，记录里只留文字
  const text = bot.platform === 'telegram' ? withoutMarks(said) : said;
  if (!text) return;
  // 网页聊天发送时已经写进去了；主人回的在 sendAsOwner 里写
  if (bot.platform === 'web') return;
  try {
    await getChatStore().appendMessage({
      platform: bot.platform,
      botId: bot.id,
      ...peer,
      message: { id: by === 'owner' ? `${OWNER_MESSAGE}${crypto.randomUUID()}` : newBotMessageId(), role: 'bot', text, timestamp: Date.now(), ...peer, from: name, broadcast: by === 'broadcast' || undefined },
      cap: CAP[peer.peerType],
    });
  } catch (e) {
    console.warn('[Chat] record bot message failed', e);
  }
}

export function peerOfTarget(target: SendTarget): { peerType: PeerType; peerId: string } | null {
  const id = target.type === 'group' ? target.groupId : target.userId;
  return id ? { peerType: target.type === 'group' ? 'group' : 'contact', peerId: String(id) } : null;
}

/** 新人进群这类通知没有会话，但回复会发到群里 */
function peerOfReply(event: BotEvent): { peerType: PeerType; peerId: string } | null {
  const peer = resolveChatMemoryPeer(event);
  if (peer) return { peerType: peer.peerType, peerId: peer.peerId };
  const { groupId } = event as { groupId?: string };
  return event.type === 'notice' && groupId ? { peerType: 'group', peerId: String(groupId) } : null;
}

/** 包装机器人：流程发送成功的每条消息都写进聊天记录，供控制台查看和大模型记忆使用 */
export function withHistory(bot: Bot, /** 这次处理里 AI 答过的话，边答边加进来 */ aiAnswers: ReadonlySet<string> = new Set()): Bot {
  return new Proxy(bot, {
    get(target, prop, receiver) {
      // 直接调用原对象，避免 reply 内部的 sendMessage 再记一次
      if (prop === 'sendMessage') {
        return async (to: SendTarget, message: Message): Promise<SendResult> => {
          const result = await target.sendMessage(to, message);
          const peer = peerOfTarget(to);
          if (result.success && !result.skipped && peer) await recordBotMessage(target, peer, message);
          return result;
        };
      }
      if (prop === 'forward') {
        return async (to: SendTarget, from: MessageEvent): Promise<SendResult> => {
          const result = await target.forward(to, from);
          const peer = peerOfTarget(to);
          if (result.success && !result.skipped && peer) await recordBotMessage(target, peer, from.content);
          return result;
        };
      }
      if (prop === 'reply') {
        return (event: BotEvent, message: Message): Promise<SendResult> =>
          sendAs(isFromAi(message, aiAnswers), async () => {
            const result = await target.reply(event, message);
            const peer = peerOfReply(event);
            if (result.success && !result.skipped && peer) {
              await recordBotMessage(target, peer, message);
            }
            return result;
          });
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}
