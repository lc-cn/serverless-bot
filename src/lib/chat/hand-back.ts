import { getChatPausedUntil, PAUSE_FOREVER, resumeChat, type ChatPeer } from '@/lib/bots/bot-settings';
import { releaseChat } from '@/lib/bots/members';
import type { BotConfig } from '@/types';
import { forgetCalled } from './call-owner';
import { listThreads } from './threads';
import { clearWaiting, markHandled, markWaiting } from './waiting';

/** 不用回了：从“等你回复”里去掉，停着的机器人也接着回；对方再说话时照常重新判断。keepTaken：有人在网页上接手着的，还由他回。返回机器人是不是刚刚开始接着回 */
export async function setAside(botId: string, peer: ChatPeer, { keepTaken = false } = {}): Promise<boolean> {
  const until = keepTaken ? await getChatPausedUntil(botId, peer) : null;
  if (until !== PAUSE_FOREVER) {
    await releaseChat(botId, peer);
    await resumeChat(botId, peer);
  }
  await forgetCalled(botId, peer);
  // 还没执行数据库迁移时没有这张表，不影响机器人接着回
  await markHandled(botId, peer).catch((e) => console.warn('[Chat] mark handled failed', e));
  return until !== null && until !== PAUSE_FOREVER;
}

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
