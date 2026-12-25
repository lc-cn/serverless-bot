import { getBotSettings, updateBotSettings, type BotSettings } from '@/lib/bots/bot-settings';

/**
 * 机器人接到了哪些人的个人账号。
 * 谁都能在自己的 Telegram 里接上任何机器人，所以要主人在设置里允许以后才处理那个账号的消息。
 */
export type PersonalAccount = BotSettings['personalAccounts'][number];

/** Telegram 的 BusinessConnection */
export type BusinessConnection = {
  id: string;
  user: { id: number; first_name: string; last_name?: string; username?: string };
  is_enabled: boolean;
  rights?: { can_reply?: boolean };
};

/** 没允许的最多记这么多，免得被陌生人塞满 */
const MAX_WAITING = 10;

/**
 * 客人在某个人的个人账号里的聊天，和他直接找机器人的聊天是两回事：
 * 记录、暂停、回复的去向都分开，所以编号里带上是谁的账号。
 */
export const peerIn = (customerId: string | number, accountId: string) => `${customerId}@${accountId}`;
export function splitPeer(peerId: string): { chatId: string; accountId?: string } {
  const [chatId, accountId] = peerId.split('@');
  // 频道可以用 @名字 当编号
  return chatId && accountId ? { chatId, accountId } : { chatId: peerId };
}

export const personalAccounts = async (botId: string): Promise<PersonalAccount[]> => (await getBotSettings(botId)).personalAccounts;

/** 接上、断开或改了权限。断开后再接上，连接的编号会变，允许过的不用再允许 */
function withConnection(list: PersonalAccount[], { id, user, is_enabled, rights }: BusinessConnection): PersonalAccount[] {
  const known = list.find((a) => a.id === String(user.id));
  // 先断开旧的、再接上新的，两条通知的顺序可能反过来
  if (!is_enabled && known?.link !== id) return list;
  const now: PersonalAccount = {
    id: String(user.id),
    // 名字可以随便起，带上用户名或编号才看得出是不是冒充的
    name: `${[user.first_name, user.last_name].filter(Boolean).join(' ').slice(0, 200)} (${user.username ? `@${user.username}` : `ID ${user.id}`})`,
    link: id,
    canReply: is_enabled && Boolean(rights?.can_reply),
    connected: is_enabled,
    allowed: known?.allowed ?? false,
  };
  const all = known ? list.map((a) => (a === known ? now : a)) : [...list, now];
  const waiting = all.filter((a) => !a.allowed && a.connected).slice(-MAX_WAITING);
  return all.filter((a) => a.allowed || waiting.includes(a));
}

export async function noteConnections(botId: string, connections: BusinessConnection[]): Promise<void> {
  await updateBotSettings(botId, (old) => {
    const personalAccounts = connections.reduce(withConnection, old.personalAccounts);
    return JSON.stringify(personalAccounts) === JSON.stringify(old.personalAccounts) ? null : { ...old, personalAccounts };
  });
}

export async function allowAccount(botId: string, accountId: string, allowed: boolean): Promise<boolean> {
  let found = false;
  await updateBotSettings(botId, (old) => {
    found = old.personalAccounts.some((a) => a.id === accountId);
    return found ? { ...old, personalAccounts: old.personalAccounts.map((a) => (a.id === accountId ? { ...a, allowed } : a)).filter((a) => a.allowed || a.connected) } : null;
  });
  return found;
}
