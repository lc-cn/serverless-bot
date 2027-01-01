import type { Bot } from '@/core/bot';
import { canBroadcastToPeople } from '@/lib/bots/platform-abilities';
import { messageTextFromMessageEvent, resolveChatMemoryPeer } from '@/lib/chat/chat-memory-peer';
import { withHistory } from '@/lib/chat/record-history';
import type { MessageEvent } from '@/types';
import { getsAutomatic } from '@/lib/notices/opt-outs';
import { optOutWord } from './rules';
import { hasReceived, isOptedOut, optIn, optOut } from './store';

/**
 * 对方回复「退订」或「订阅」时记下来并告诉他结果，返回 true 表示处理了。
 * 群发和自动消息一起停。两样都没收到过的人说这个词，多半是在说别的事：以后也不给他发，但这句照常交给机器人回答。
 */
export async function handleOptOut(bot: Bot, event: MessageEvent): Promise<boolean> {
  const peer = resolveChatMemoryPeer(event);
  if (peer?.peerType !== 'contact' || !canBroadcastToPeople(bot.platform)) return false;
  const said = messageTextFromMessageEvent(event);
  const word = optOutWord(said);
  if (!word) return false;
  const chinese = /\p{Script=Han}|^td/iu.test(said.trim());
  let text: string;
  try {
    const [out, received] = await Promise.all([isOptedOut(bot.id, peer.peerId), hasReceived(bot.id, peer.peerId).then(async (yes) => yes || (await getsAutomatic(bot.id, peer.peerId)))]);
    if (word === 'leave') {
      if (!out) await optOut(bot.id, peer.peerId);
      text = chinese ? '好的，以后不会再给你发群发和自动消息。想重新接收，回复「订阅」。' : "Done. You won't get these messages anymore. Reply SUBSCRIBE to get them again.";
    } else {
      if (!out) return false;
      await optIn(bot.id, peer.peerId);
      text = chinese ? '好的，之后有消息会再发给你。' : "Done. You'll get these messages again.";
    }
    if (!received) return false;
  } catch (e) {
    // 刚升级、还没执行数据库迁移时没有这张表，也就没有群发过
    console.warn('[broadcast] opt out failed', e);
    return false;
  }
  const sent = await withHistory(bot).reply(event, [{ type: 'text', data: { text } }]);
  if (!sent.success) console.warn('[broadcast] opt out reply failed', sent.error);
  return true;
}
