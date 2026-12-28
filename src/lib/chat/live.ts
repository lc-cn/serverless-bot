import type { ChatPeer } from '@/lib/bots/bot-settings';

/**
 * 会话有变化时，马上告诉正开着的客服页面和网页聊天窗口，不用等它们下次来取。
 * 只说哪个会话变了，内容由对方自己来取，权限检查和平时一样。
 * 只在本进程里有效；别的进程里的变化，靠页面隔一会儿来取一次。
 */
type Listener = (chat: string) => void;
/** 页面和接口分开打包，放在全局才是同一份 */
const listeners = ((globalThis as { __liveChats?: Map<string, Set<Listener>> }).__liveChats ??= new Map());

export const chatKey = (peer: ChatPeer) => `${peer.peerType}:${peer.peerId}`;

export function announce(botId: string, peer: ChatPeer): void {
  for (const tell of listeners.get(botId) ?? []) tell(chatKey(peer));
}

export function onChatChange(botId: string, listener: Listener): () => void {
  const mine = listeners.get(botId) ?? new Set();
  listeners.set(botId, mine.add(listener));
  return () => {
    mine.delete(listener);
    if (mine.size === 0 && listeners.get(botId) === mine) listeners.delete(botId);
  };
}
