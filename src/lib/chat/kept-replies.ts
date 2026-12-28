import type { Bot } from '@/core/bot';
import { keepsUntilNextMessage } from '@/lib/bots/wechat-mp-error';
import type { ChatPeer } from '@/lib/bots/bot-settings';
import { db } from '@/lib/data-layer';
import { getChatStore } from '@/lib/persistence';
import { deliveryData, KEEP_REPLY_MS, messageRowId } from '@/lib/persistence/chat-store';
import { isWebhookFlowAsync } from '@/lib/webhook/webhook-env';
import { canSendLater } from '@/lib/runtime/wechat-mp-late';
import { MAX_PASSIVE_BYTES } from '@/lib/runtime/wechat-mp-passive-context';
import { splitText, utf8Bytes } from '@/lib/shared/split-text';
import { announce } from './live';
import { OWNER_MESSAGE } from './owner-message';

/**
 * 公众号不能主动发消息时，主人的回复先留在聊天记录里，对方下次说话时随响应带上。
 * 状态记在这条消息的 raw_data 里，会话页据此显示。
 */

const WAITING = deliveryData('waiting');
const SENT = deliveryData('sent');

/** unknown：公众号还没试过，发之前说不准 */
export type CanPush = 'yes' | 'no' | 'unknown';

/** 能不能主动发消息。公众号要看试过的结果，或有没有存过回复 */
export async function canPush(bot: { id: string; platform: string }): Promise<CanPush> {
  if (bot.platform !== 'wechat_mp') return 'yes';
  const can = await canSendLater(bot.id);
  if (can) return can;
  const row = await db
    .queryOne("SELECT id FROM messages WHERE bot_id = ? AND platform = 'wechat_mp' AND raw_data IN (?, ?) LIMIT 1", [bot.id, WAITING, SENT])
    .catch(() => null);
  return row ? 'no' : 'unknown';
}

export type KeptReply = { rowId: string; text: string };

/** 这次没发出去，但对方再说话时能带上 */
export async function canKeep(bot: Pick<Bot, 'platform'>, peer: ChatPeer, error: string | undefined): Promise<boolean> {
  // 异步处理时响应里带不了内容，存下也送不到
  return bot.platform === 'wechat_mp' && peer.peerType === 'contact' && keepsUntilNextMessage(error ?? '') && !(await isWebhookFlowAsync());
}

/** 没存住时抛出错误，不能让主人以为存好了。太长的分成几条，每条都能放进一次响应 */
export async function keepReply(bot: Pick<Bot, 'id' | 'platform'>, peer: ChatPeer, text: string): Promise<void> {
  // 排在刚发出的前一段后面
  const now = Date.now() + 1;
  const rowIds: string[] = [];
  try {
    for (const [i, part] of splitText(text, MAX_PASSIVE_BYTES, utf8Bytes).entries()) {
      const id = `${OWNER_MESSAGE}${crypto.randomUUID()}`;
      rowIds.push(messageRowId(bot.platform, bot.id, peer.peerType, peer.peerId, id));
      await keepPart(bot, peer, id, part, now + i);
    }
  } catch (e) {
    // 主人会看到没发出去、再发一次，所以不能留下前面几条
    for (const rowId of rowIds) await db.execute('DELETE FROM messages WHERE id = ?', [rowId]).catch(() => undefined);
    throw e;
  }
}

async function keepPart(bot: Pick<Bot, 'id' | 'platform'>, peer: ChatPeer, id: string, text: string, timestamp: number): Promise<void> {
  await getChatStore().appendMessage({
    platform: bot.platform,
    botId: bot.id,
    ...peer,
    message: { id, role: 'bot', text, timestamp, ...peer },
    cap: 500,
  });
  const { changes } = await db.execute('UPDATE messages SET raw_data = ?, created_at = ? WHERE id = ?', [
    WAITING,
    new Date(timestamp).toISOString(),
    messageRowId(bot.platform, bot.id, peer.peerType, peer.peerId, id),
  ]);
  if (changes !== 1) throw new Error('reply was not kept');
}

/**
 * 按顺序取出这次响应放得下的回复，同时记成已发出。对方连发几条时只会取到一次。
 * roomLeft 是还能放的字节数，还没算好时可以先给 Promise，同时开始读；more 表示后面还有，要等对方再说话。
 */
export async function takeKeptReplies(botId: string, peerId: string, roomLeft: number | Promise<number>): Promise<{ taken: KeptReply[]; more: boolean }> {
  const taken: KeptReply[] = [];
  try {
    const rows = await db.query<{ id: string; content: string; created_at: string }>(
      `SELECT id, content, created_at FROM messages
       WHERE bot_id = ? AND platform = 'wechat_mp' AND peer_type = 'contact' AND peer_id = ? AND raw_data = ?
       ORDER BY created_at`,
      [botId, peerId, WAITING],
    );
    let room = await roomLeft;
    for (const row of rows) {
      if (new Date(row.created_at).getTime() < Date.now() - KEEP_REPLY_MS) continue;
      // 合并成一条时，中间有换行
      room -= utf8Bytes(row.content) + 1;
      if (room < -1) return { taken, more: true };
      const { changes } = await db.execute('UPDATE messages SET raw_data = ? WHERE id = ? AND raw_data = ?', [SENT, row.id, WAITING]);
      if (changes === 1) taken.push({ rowId: row.id, text: row.content });
    }
    if (taken.length) announce(botId, { peerType: 'contact', peerId });
    return { taken, more: false };
  } catch (e) {
    console.warn('[Chat] read kept replies failed', e);
    return { taken, more: false };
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
