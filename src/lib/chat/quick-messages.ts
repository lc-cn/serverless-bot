import { getKvRedis } from '@/lib/data-layer';
import { wechatMpPassiveReplyStorage } from '@/lib/runtime/wechat-mp-passive-context';
import type { BotEvent } from '@/types';
import { resolveChatMemoryPeer } from './chat-memory-peer';

const WAIT_MS = 1_500;

/**
 * 私聊里一句话常常分成几条发。AI 回答前稍等片刻，这时又来了一条的话，
 * 前面的不单独回答，由最后一条结合聊天记录一起回答。返回 true 表示这条不用回答了。
 *
 * @param answerer 谁来回答；后一条由别的规则回复时，这一条仍要自己回答
 */
export async function isAnsweredWithLater(event: BotEvent, answerer: string): Promise<boolean> {
  const peer = resolveChatMemoryPeer(event);
  // Discord 的每条命令都要单独答复；公众号随响应回复时只有 5 秒
  if (peer?.peerType !== 'contact' || ['sandbox', 'discord'].includes(peer.platform)) return false;
  if (wechatMpPassiveReplyStorage.getStore()?.open) return false;
  try {
    const kv = getKvRedis();
    const key = `chat:ai-latest:${peer.botId}:${peer.peerId}:${answerer}`;
    // 加前缀，免得纯数字的长编号读出来时丢失精度
    const mine = `m:${event.id}`;
    await kv.set(key, mine, { ex: 60 });
    await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
    const latest = await kv.get<string>(key);
    return latest != null && latest !== mine;
  } catch (e) {
    console.warn('[Chat] check later messages failed', e);
    return false;
  }
}
