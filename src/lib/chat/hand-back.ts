import { resumeChat, type ChatPeer } from '@/lib/bots/bot-settings';
import { releaseChat } from '@/lib/bots/members';
import type { BotConfig } from '@/types';
import { forgetCalled } from './call-owner';
import { listThreads } from './threads';
import { clearWaiting, markHandled, markWaiting } from './waiting';

/** 把一个会话交还给自动回复。返回 true：停着的时候对方说了话还没人回，机器人不会补答，留在“等你回复”里 */
export async function handBack(bot: Pick<BotConfig, 'id' | 'platform'>, peer: ChatPeer): Promise<boolean> {
  await releaseChat(bot.id, peer);
  await resumeChat(bot.id, peer);
  await forgetCalled(bot.id, peer);
  const thread = (await listThreads(bot).catch(() => [])).find((x) => x.type === peer.peerType && x.id === peer.peerId);
  const unanswered = peer.peerType === 'contact' && thread?.last.from === 'them' && thread.waiting !== null;
  if (unanswered) {
    await clearWaiting(bot.id, peer);
    await markWaiting(bot.id, peer, 'missed');
  } else await markHandled(bot.id, peer).catch((e) => console.warn('[Chat] mark handled failed', e));
  return unanswered;
}
