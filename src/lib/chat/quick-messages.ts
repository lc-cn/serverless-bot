import { getKvRedis } from '@/lib/data-layer';
import { isWebhookFlowAsync } from '@/lib/webhook/webhook-env';
import { wechatMpPassiveReplyStorage } from '@/lib/runtime/wechat-mp-passive-context';
import type { BotEvent } from '@/types';
import { resolveChatMemoryPeer } from './chat-memory-peer';

const WAIT_MS = 1_500;

/** 编号加了前缀，免得纯数字的长编号读出来时丢失精度 */
type Latest = { at: number; id: string };

/** a 是不是比 b 晚发。平台给的时间多半只到秒，同一秒里再比递增的编号；分不出来就不算 */
function isLater(a: Latest, b: Latest): boolean {
  if (a.at !== b.at) return a.at > b.at;
  const [x, y] = [a.id, b.id].map((id) => /^(?:[a-z]+:)+(\d+)$/.exec(id)?.[1]);
  return x != null && y != null && BigInt(x) > BigInt(y);
}

/**
 * 私聊里一句话常常分成几条发。AI 回答前稍等片刻，这时又来了一条的话，
 * 前面的不单独回答，由最后一条结合聊天记录一起回答。返回 true 表示这条不用回答了。
 * 只让位给更晚发的消息：重试或迟到的旧消息不会顶掉新消息。
 *
 * @param answerer 谁来回答；后一条由别的规则回复时，这一条仍要自己回答
 */
export async function isAnsweredWithLater(event: BotEvent, answerer: string): Promise<boolean> {
  const peer = resolveChatMemoryPeer(event);
  // Discord 的每条命令都要单独答复；公众号随响应回复时只有 5 秒
  if (peer?.peerType !== 'contact' || ['sandbox', 'discord'].includes(peer.platform)) return false;
  if (wechatMpPassiveReplyStorage.getStore()?.open) return false;
  try {
    // 队列里的消息一条跑完才跑下一条，等也等不到后面的
    if (await isWebhookFlowAsync()) return false;
    const kv = getKvRedis();
    const key = `chat:ai-latest:${peer.botId}:${peer.peerId}:${answerer}`;
    const mine: Latest = { at: event.timestamp, id: `m:${event.id}` };
    const before = await kv.get<Latest>(key);
    // 后面的消息可能已经答完了，没有看到这一条
    if (before && isLater(before, mine)) return false;
    await kv.set(key, mine, { ex: 60 });
    await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
    const latest = await kv.get<Latest>(key);
    return latest != null && isLater(latest, mine);
  } catch (e) {
    console.warn('[Chat] check later messages failed', e);
    return false;
  }
}
