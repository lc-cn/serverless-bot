import type { BotEvent, MessageEvent, NoticeEvent } from '@/types';

/** QQ 频道的编号全是数字，群的不是。频道这一版不管 */
const isQQChannel = (id: string) => /^\d+$/.test(id);

/** 事件发生在哪个群：QQ 和 Telegram 是群编号，Discord 是服务器编号。私聊、频道和不支持的平台返回 null */
export function communityIdOf(event: BotEvent): string | null {
  const { groupId, guildId } = event as MessageEvent & NoticeEvent;
  if (event.platform === 'discord') return guildId || null;
  if (!groupId || (event.type === 'message' && event.subType !== 'group')) return null;
  if (event.platform === 'qq') return isQQChannel(groupId) ? null : groupId;
  if (event.platform !== 'telegram') return null;
  const raw = event.raw as { chat?: { type?: string }; message?: { chat?: { type?: string } } } | undefined;
  return (raw?.chat ?? raw?.message?.chat)?.type === 'channel' ? null : groupId;
}
