import type { Bot } from '@/core/bot';
import { getChatStore } from '@/lib/persistence';
import { saveMessage, type PeerType } from '@/lib/persistence/chat-store';
import { stopTyping } from '@/lib/webchat/typing';
import type { BotEvent, Message, MessageEvent, SendResult, SendTarget } from '@/types';
import type { ReplyButton } from '@/lib/bots/reply-extras';
import { withoutMarks } from '@/lib/shared/plain-marks';
import { OWNER_MESSAGE } from './owner-message';
import { resolveChatMemoryPeer } from './chat-memory-peer';

const CAP: Record<PeerType, number> = { contact: 500, group: 1000 };

function messageText(message: Message): string {
  return message
    .map((seg) => {
      const data = seg.data as { text?: string; userId?: string; name?: string };
      if (seg.type === 'text') return data.text ?? '';
      if (seg.type === 'at') return `@${data.name || data.userId || ''}`;
      if (seg.type === 'image') return '[图片]\n';
      if (seg.type === 'buttons') return `\n[按钮] ${(seg.data as { buttons: ReplyButton[] }).buttons.map((b) => b.text).join(' / ')}`;
      return `[${seg.type}]`;
    })
    .join('')
    .trim();
}

/** 把机器人发出的消息写进聊天记录，失败只记日志，不影响发送结果。网页聊天例外：写进去才算发出，没写进去就报错 */
export async function recordBotMessage(
  bot: Pick<Bot, 'id' | 'platform'>,
  peer: { peerType: PeerType; peerId: string },
  message: Message,
  /** owner：主人在控制台里亲自发的；broadcast：群发 */
  by: 'bot' | 'owner' | 'broadcast' = 'bot',
): Promise<void> {
  const said = messageText(message);
  // Telegram 会把这些符号显示成加粗，记录里只留文字
  const text = bot.platform === 'telegram' ? withoutMarks(said) : said;
  if (!text) return;
  const onWeb = bot.platform === 'web';
  const save: typeof saveMessage = onWeb ? saveMessage : (params) => getChatStore().appendMessage(params);
  const plain = message.every((seg) => seg.type === 'text');
  try {
    await save({
      platform: bot.platform,
      botId: bot.id,
      ...peer,
      message: { id: `${by === 'owner' ? OWNER_MESSAGE : 'bot-'}${crypto.randomUUID()}`, role: 'bot', text, timestamp: Date.now(), ...peer, broadcast: by === 'broadcast' || undefined, content: onWeb && !plain ? message : undefined },
      cap: CAP[peer.peerType],
    });
    if (onWeb) stopTyping(bot.id, peer.peerId);
  } catch (e) {
    if (onWeb) throw e;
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
export function withHistory(bot: Bot): Bot {
  return new Proxy(bot, {
    get(target, prop, receiver) {
      // 直接调用原对象，避免 reply 内部的 sendMessage 再记一次
      if (prop === 'sendMessage') {
        return async (to: SendTarget, message: Message): Promise<SendResult> => {
          const result = await target.sendMessage(to, message);
          const peer = peerOfTarget(to);
          if (result.success && peer) await recordBotMessage(target, peer, message);
          return result;
        };
      }
      if (prop === 'forward') {
        return async (to: SendTarget, from: MessageEvent): Promise<SendResult> => {
          const result = await target.forward(to, from);
          const peer = peerOfTarget(to);
          if (result.success && peer) await recordBotMessage(target, peer, from.content);
          return result;
        };
      }
      if (prop === 'reply') {
        return async (event: BotEvent, message: Message): Promise<SendResult> => {
          const result = await target.reply(event, message);
          const peer = peerOfReply(event);
          if (result.success && peer) {
            await recordBotMessage(target, peer, message);
          }
          return result;
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}
