import { getKvRedis } from '@/lib/data-layer';
import { isWebhookFlowAsync } from '@/lib/webhook/webhook-env';
import { wechatMpPassiveReplyStorage } from '@/lib/runtime/wechat-mp-passive-context';
import type { BotEvent, MessageEvent } from '@/types';
import { messageTextFromMessageEvent, resolveChatMemoryPeer } from './chat-memory-peer';

const WAIT_MS = 1_500;
/** 已经是问完的一句，多半不会马上接着说，少等一会儿 */
const ASKED_WAIT_MS = 600;
const isAsked = (event: BotEvent) => event.type === 'message' && /[?？吗呢]\s*$/.test(messageTextFromMessageEvent(event as MessageEvent));

type Latest = { at: number; arrived: number };

/** a 是不是比 b 晚发。平台给的时间多半只到秒，同一秒里再比到达的先后 */
function isLater(a: Latest, b: Latest): boolean {
  return a.at !== b.at ? a.at > b.at : a.arrived > b.arrived;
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
  // Discord 的每条命令都要单独答复；Telegram 等这一条处理完才送来下一条，等不到；公众号随响应回复时来不及
  if (peer?.peerType !== 'contact' || ['sandbox', 'discord', 'telegram'].includes(peer.platform)) return false;
  if (wechatMpPassiveReplyStorage.getStore()?.open) return false;
  try {
    // 队列里的消息一条跑完才跑下一条，等也等不到后面的
    if (await isWebhookFlowAsync()) return false;
    const kv = getKvRedis();
    const key = `chat:ai-latest:${peer.botId}:${peer.peerId}:${answerer}`;
    const mine: Latest = { at: event.timestamp, arrived: Date.now() };
    const before = await kv.get<Latest>(key);
    // 后面的消息可能已经答完了，没有看到这一条
    if (before && isLater(before, mine)) return false;
    await kv.set(key, mine, { ex: 60 });
    await new Promise((resolve) => setTimeout(resolve, isAsked(event) ? ASKED_WAIT_MS : WAIT_MS));
    const latest = await kv.get<Latest>(key);
    return latest != null && isLater(latest, mine);
  } catch (e) {
    console.warn('[Chat] check later messages failed', e);
    return false;
  }
}
