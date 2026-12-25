import type { Bot } from '@/core/bot';
import { keepsUntilNextMessage } from '@/lib/bots/wechat-mp-error';
import type { ChatPeer } from '@/lib/bots/bot-settings';
import { db } from '@/lib/data-layer';
import { getChatStore } from '@/lib/persistence';
import { deliveryData, KEEP_REPLY_MS, messageRowId } from '@/lib/persistence/chat-store';
import { isWebhookFlowAsync } from '@/lib/webhook/webhook-env';
import { OWNER_MESSAGE } from './owner-message';

/**
 * 公众号不能主动发消息时，主人的回复先留在聊天记录里，对方下次说话时随响应带上。
 * 状态记在这条消息的 raw_data 里，会话页据此显示。
 */

const WAITING = deliveryData('waiting');
const SENT = deliveryData('sent');

export type KeptReply = { rowId: string; text: string };

/** 这次没发出去，但对方再说话时能带上 */
export async function canKeep(bot: Pick<Bot, 'platform'>, peer: ChatPeer, error: string | undefined): Promise<boolean> {
  // 异步处理时响应里带不了内容，存下也送不到
  return bot.platform === 'wechat_mp' && peer.peerType === 'contact' && keepsUntilNextMessage(error ?? '') && !(await isWebhookFlowAsync());
}

/** 没存住时抛出错误，不能让主人以为存好了 */
export async function keepReply(bot: Pick<Bot, 'id' | 'platform'>, peer: ChatPeer, text: string): Promise<void> {
  const id = `${OWNER_MESSAGE}${crypto.randomUUID()}`;
  await getChatStore().appendMessage({
    platform: bot.platform,
    botId: bot.id,
    ...peer,
    message: { id, role: 'bot', text, timestamp: Date.now(), ...peer },
    cap: 500,
  });
  const { changes } = await db.execute('UPDATE messages SET raw_data = ? WHERE id = ?', [
    WAITING,
    messageRowId(bot.platform, bot.id, peer.peerType, peer.peerId, id),
  ]);
  if (changes !== 1) throw new Error('reply was not kept');
}

/** 取出要随这次响应带给对方的回复，同时记成已发出。对方连发几条时只会取到一次 */
export async function takeKeptReplies(botId: string, peerId: string): Promise<KeptReply[]> {
  try {
    const rows = await db.query<{ id: string; content: string; created_at: string }>(
      `SELECT id, content, created_at FROM messages
       WHERE bot_id = ? AND platform = 'wechat_mp' AND peer_type = 'contact' AND peer_id = ? AND raw_data = ?
       ORDER BY created_at`,
      [botId, peerId, WAITING],
    );
    const taken: KeptReply[] = [];
    for (const row of rows) {
      if (new Date(row.created_at).getTime() < Date.now() - KEEP_REPLY_MS) continue;
      const { changes } = await db.execute('UPDATE messages SET raw_data = ? WHERE id = ? AND raw_data = ?', [SENT, row.id, WAITING]);
      if (changes === 1) taken.push({ rowId: row.id, text: row.content });
    }
    return taken;
  } catch (e) {
    console.warn('[Chat] read kept replies failed', e);
    return [];
  }
}

/** 这次没能带上，下次再带 */
export async function putBackReplies(replies: KeptReply[]): Promise<void> {
  for (const { rowId } of replies) {
    await db
      .execute('UPDATE messages SET raw_data = ? WHERE id = ?', [WAITING, rowId])
      .catch((e) => console.warn('[Chat] put back kept reply failed', e));
  }
}
