import { db } from '@/lib/data-layer';
import { getChatStore } from '@/lib/persistence';
import type { ChatMessage, PeerType } from '@/lib/persistence/chat-store';
import { apiMessage } from '@/lib/i18n/api-message';
import { OWNER_MESSAGE } from './owner-message';
import { keyOfPeer, lookOfPeers } from './peer-name';

const PEERS_AT_ONCE = 100;
const MESSAGES_AT_ONCE = 500;

/** 表格软件会把 = + - @ 开头的内容当公式执行，前面加一个单引号 */
const cell = (value: string) => {
  const safe = /^[\s]*[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};
export const csvRow = (cells: string[]) => `${cells.map(cell).join(',')}\r\n`;

/** 2026-12-25 09:30:00，按看的人所在的时区 */
function clock(timeZone: string): (at: number) => string {
  const options = { dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23' } as const;
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat('sv-SE', { ...options, timeZone });
  } catch {
    format = new Intl.DateTimeFormat('sv-SE', { ...options, timeZone: 'UTC' });
  }
  return (at) => format.format(at);
}

/** 一个机器人的全部聊天记录。一个会话接一个会话，里面按时间排。边查边给，不把全部内容放进内存 */
export async function* exportChats(bot: { id: string; platform: string }, timeZone: string, locale: string): AsyncGenerator<string> {
  const word = (key: string) => apiMessage(`export.${key}`, {}, locale);
  const [bySelf, byOwner, byBroadcast, person, group] = await Promise.all([word('bot'), word('owner'), word('broadcast'), word('person'), word('group')]);
  const time = clock(timeZone);
  const speaker = (m: ChatMessage, peerName: string) => {
    if (m.role === 'user') return m.from || peerName;
    if (m.broadcast) return byBroadcast;
    return m.id.startsWith(OWNER_MESSAGE) ? byOwner : bySelf;
  };

  // 开头的标记让 Excel 认出是 UTF-8，不然中文是乱码
  yield `\uFEFF${csvRow(await Promise.all(['time', 'type', 'chat', 'chatId', 'speaker', 'text'].map((x) => word(`column.${x}`))))}`;

  const peers = await db.query<{ peer_type: PeerType; peer_id: string }>(
    `SELECT peer_type, peer_id FROM messages WHERE bot_id = ? AND platform = ? AND peer_id <> ''
     GROUP BY peer_type, peer_id ORDER BY MAX(created_at) DESC`,
    [bot.id, bot.platform],
  );
  for (let i = 0; i < peers.length; i += PEERS_AT_ONCE) {
    const some = peers.slice(i, i + PEERS_AT_ONCE).map((x) => ({ type: x.peer_type, id: String(x.peer_id) }));
    const looks = await lookOfPeers(bot, some, locale);
    for (const peer of some) {
      const { name } = looks.get(keyOfPeer(peer))!;
      const rows: ChatMessage[] = [];
      // 每个会话最多存一千条
      for (let offset = 0; ; offset += MESSAGES_AT_ONCE) {
        const page = await getChatStore().listMessages({ platform: bot.platform, botId: bot.id, peerType: peer.type, peerId: peer.id, limit: MESSAGES_AT_ONCE, offset });
        rows.push(...page);
        if (page.length < MESSAGES_AT_ONCE) break;
      }
      const text = rows
        .reverse()
        .map((m) => csvRow([time(m.timestamp), peer.type === 'group' ? group : person, name, peer.id, speaker(m, name), m.text]))
        .join('');
      if (text) yield text;
    }
  }
}
