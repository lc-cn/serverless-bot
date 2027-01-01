import { PAUSE_FOR_HUMAN_MS, type ChatPeer } from '@/lib/bots/bot-settings';
import { getKvRedis } from '@/lib/data-layer';
import type { SendTarget } from '@/types';

type Called = { type: 'private' | 'group'; id: string };
const keyOf = (botId: string, peer: ChatPeer) => `bots:called:${botId}:${peer.peerType}:${peer.peerId}`;

/** 机器人停下等主人来回时记住叫了谁，对方接着说的话也转给他 */
/** 主人在聊天软件里回过这位客人，停着的时候他接着说的话转给谁 */
export const chattingKey = (botId: string, peer: ChatPeer) => `bots:chatting:${botId}:${peer.peerId}`;

export async function rememberCalled(botId: string, peer: ChatPeer, to: Called): Promise<void> {
  // 顾客本人就是收件人时（自己试），不把话再发回给他
  if (to.type === 'private' && peer.peerType === 'contact' && to.id === peer.peerId) return;
  await getKvRedis()
    .set(keyOf(botId, peer), JSON.stringify(to), { ex: PAUSE_FOR_HUMAN_MS / 1000 })
    .catch((e) => console.warn('[Chat] remember called failed', e));
}

export async function calledFor(botId: string, peer: ChatPeer): Promise<SendTarget | null> {
  const saved = await getKvRedis()
    .get<string | Called>(keyOf(botId, peer))
    .catch(() => null);
  if (!saved) return null;
  const { type, id }: Called = typeof saved === 'string' ? JSON.parse(saved) : saved;
  return type === 'group' ? { type, groupId: id } : { type, userId: id };
}

/** 交还给机器人以后不再转 */
export const forgetCalled = (botId: string, peer: ChatPeer): Promise<unknown> =>
  getKvRedis()
    .del(keyOf(botId, peer))
    .then(() => getKvRedis().del(chattingKey(botId, peer)))
    .catch((e) => console.warn('[Chat] forget called failed', e));
