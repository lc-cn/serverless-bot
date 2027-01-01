import { listChatPauses } from '@/lib/bots/bot-settings';
import { ownersPeers } from '@/lib/bots/owner-place';
import { listMoods, peersByTagText } from '@/lib/customers/profile';
import { db } from '@/lib/data-layer';
import { BROADCAST_ROLE, type PeerType } from '@/lib/persistence/chat-store';
import { OWNER_MESSAGE } from './owner-message';
import { avatarUrl, keyOfPeer, lookOfPeers } from './peer-name';
import { listWaiting, WAITING_MS, type WaitingReason } from './waiting';

const MAX_THREADS = 200;
/** 群发一次会给很多会话各加一条，算进来的话，还在等回复的人就被挤下去了 */
const NOT_BROADCAST = `role <> '${BROADCAST_ROLE}'`;
/** 刚说的话机器人可能正在回，先不算没人回 */
const JUST_NOW_MS = 20_000;

export type ChatThread = {
  /** 谁在跟；没有同事一起接待时不写 */
  assignee?: string;
  type: PeerType;
  id: string;
  /** 已经是可以直接显示的名字 */
  name: string;
  /** 平台没给名字，name 是代称 */
  unnamed: boolean;
  /** 平台给的名字，没有时为空。name 可能是主人起的备注名，不能发给对方 */
  nick: string;
  avatar: string | null;
  last: { text: string; at: number; from: 'them' | 'bot' | 'owner' };
  /** 正在由主人接手，到这个时间为止 */
  pausedUntil: number | null;
  /** 要主人来回的原因；new：私聊里最后一句是对方说的，还没有人回 */
  waiting: WaitingReason | 'new' | null;
  /** 从什么时候开始等的 */
  waitingSince: number | null;
  /** 着急的原因，和引起它的那句话的时间 */
  mood?: { why: string; at: number };
  /** 对方最后说的那句 */
  asked?: string;
  /** 按标签查到时，是哪个标签 */
  tag?: string;
  /** 按内容查到的那句 */
  found?: string;
};

/** 主人约好的事到了时间：和对方多久没说话无关 */
const isPlanned = (reason?: string) => reason === 'due' || reason === 'unsent';

type Row = { peer_type: PeerType; peer_id: string; id: string; role: string; content: string; created_at: string };

/** 命中内容前后各留一点，长消息里也看得到查的词 */
const around = (text: string, words: string) => {
  const at = text.toLowerCase().indexOf(words.toLowerCase());
  if (at <= 20) return text.slice(0, 200);
  // 英文不从单词中间切开
  const from = Math.max(at - 12, text.lastIndexOf(' ', at - 12) + 1 || at - 12);
  const word = text.slice(from, at).search(/(?<=\s)\S/);
  return `…${text.slice(/[a-z]/i.test(text[from - 1]) && word > 0 ? from + word : from, at + 160)}`;
};

/** 说过这些字的会话，值是最近的那句 */
async function findSaid(bot: { id: string; platform: string }, words: string): Promise<Map<string, string>> {
  const rows = await db.query<{ peer_type: PeerType; peer_id: string; content: string }>(
    `SELECT peer_type, peer_id, content FROM messages
     WHERE platform = ? AND bot_id = ? AND ${NOT_BROADCAST} AND LOWER(content) LIKE ? ESCAPE '!' ORDER BY created_at DESC LIMIT 1000`,
    [bot.platform, bot.id, `%${words.toLowerCase().replaceAll(/[!%_]/g, '!$&')}%`],
  );
  const found = new Map<string, string>();
  for (const x of rows) {
    const key = `${x.peer_type}:${x.peer_id}`;
    if (!found.has(key)) found.set(key, around(x.content, words));
  }
  return found;
}

/** 聊过的会话，最近的在前；words：只要名字里有、说过这些字的，或编号就是它的 */
export async function listThreads(bot: { id: string; platform: string }, words = '', locale?: string): Promise<ChatThread[]> {
  const said = words ? await findSaid(bot, words) : null;
  const [rows, asks, pauses, marks, moods, tagged, mine] = await Promise.all([
    db.query<Row>(
      `SELECT m.peer_type, m.peer_id, m.id, m.role, m.content, m.created_at
       FROM messages m
       JOIN (
         SELECT peer_type, peer_id, MAX(created_at) AS last_at FROM messages
         WHERE platform = ? AND bot_id = ? AND peer_id <> '' AND ${NOT_BROADCAST}
         GROUP BY peer_type, peer_id ORDER BY last_at DESC LIMIT ${MAX_THREADS}
       ) t ON t.peer_type = m.peer_type AND t.peer_id = m.peer_id AND t.last_at = m.created_at
       WHERE m.platform = ? AND m.bot_id = ? AND m.${NOT_BROADCAST}
       ORDER BY m.created_at DESC`,
      [bot.platform, bot.id, bot.platform, bot.id],
    ),
    db.query<{ peer_type: PeerType; peer_id: string; content: string; created_at: string }>(
      `SELECT m.peer_type, m.peer_id, m.content, m.created_at FROM messages m
       JOIN (
         SELECT peer_type, peer_id, MAX(created_at) AS last_at FROM messages
         WHERE platform = ? AND bot_id = ? AND peer_id <> '' AND role = 'user'
         GROUP BY peer_type, peer_id ORDER BY last_at DESC LIMIT ${MAX_THREADS}
       ) t ON t.peer_type = m.peer_type AND t.peer_id = m.peer_id AND t.last_at = m.created_at
       WHERE m.platform = ? AND m.bot_id = ? AND m.role = 'user'`,
      [bot.platform, bot.id, bot.platform, bot.id],
    ),
    listChatPauses(bot.id).catch(() => []),
    listWaiting(bot.id).catch(() => null),
    listMoods(bot.id).catch(() => null),
    words ? peersByTagText(bot.id, words).catch(() => null) : null,
    ownersPeers(bot.id),
  ]);
  // 约好跟进的人可能很久没说话，不在最近的会话里，也要列出来
  const listed = new Set(rows.map((r) => `${r.peer_type}:${r.peer_id}`));
  for (const [key, mark] of marks ?? []) {
    if (!isPlanned(mark.reason) || listed.has(key) || mark.at < Date.now() - WAITING_MS) continue;
    const [type, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
    const row = await db.queryOne<Row>(
      `SELECT peer_type, peer_id, id, role, content, created_at FROM messages WHERE platform = ? AND bot_id = ? AND peer_type = ? AND peer_id = ? AND ${NOT_BROADCAST} ORDER BY created_at DESC LIMIT 1`,
      [bot.platform, bot.id, type, id],
    );
    // 聊天记录过期删掉了，人还是要列出来
    rows.push(row ?? { peer_type: type as PeerType, peer_id: id, id: '', role: 'assistant', content: '', created_at: new Date(mark.at).toISOString() });
  }
  const paused = new Map(pauses.map((p) => [`${p.peerType}:${p.peerId}`, p.until]));
  const asked = new Map(asks.map((x) => [`${x.peer_type}:${x.peer_id}`, x.content.slice(0, 200)]));
  // 等着的人后来又说了别的、机器人答上了，要给主人看的是当时没答上的那句
  const lastSaid = new Map(asks.map((x) => [`${x.peer_type}:${x.peer_id}`, new Date(x.created_at).getTime()]));
  const unheard = new Set(rows.filter((r) => r.role === 'user').map((r) => `${r.peer_type}:${r.peer_id}`));
  const since = [...(marks ?? [])].filter(([key, mark]) => !unheard.has(key) && mark.reason !== 'done' && mark.at > Date.now() - WAITING_MS && (lastSaid.get(key) ?? 0) > mark.at);
  await Promise.all(since.map(async ([key, mark]) => {
    const [type, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
    const row = await db.queryOne<{ content: string }>(
      `SELECT content FROM messages WHERE platform = ? AND bot_id = ? AND peer_type = ? AND peer_id = ? AND role = 'user' AND created_at <= ? ORDER BY created_at DESC LIMIT 1`,
      [bot.platform, bot.id, type, id, new Date(mark.at).toISOString()],
    ).catch(() => null);
    if (row) asked.set(key, row.content.slice(0, 200));
  }));
  const looks = await lookOfPeers(bot, rows.map((row) => ({ type: row.peer_type, id: row.peer_id })), locale);
  const threads = new Map<string, ChatThread>();
  for (const row of rows) {
    const key = `${row.peer_type}:${row.peer_id}`;
    const from = row.role !== 'bot' ? 'them' : row.id.split(':').at(-1)!.startsWith(OWNER_MESSAGE) ? 'owner' : 'bot';
    // 同一毫秒里有两条时，以回复为准
    if (threads.has(key) && from === 'them') continue;
    const at = new Date(row.created_at).getTime();
    const mark = marks?.get(key);
    const unseen = mark?.reason !== 'done' || at > mark.at;
    // 主人自己试的时候没答上来，不用催他去回自己
    const own = row.peer_type === 'contact' && mine.has(row.peer_id);
    const isNew = !own && row.peer_type === 'contact' && from === 'them' && !row.content.startsWith('/start') && unseen && at < Date.now() - JUST_NOW_MS;
    const peer = { type: row.peer_type, id: row.peer_id };
    const { name, unnamed, nick, avatar } = looks.get(keyOfPeer(peer))!;
    const since = isPlanned(mark?.reason) ? mark!.at : at;
    const waiting = since < Date.now() - WAITING_MS ? null : mark && mark.reason !== 'done' && !(own && (mark.reason === 'unsure' || mark.reason === 'missed')) ? mark.reason : isNew ? 'new' : null;
    threads.set(key, {
      ...peer,
      name,
      unnamed,
      nick,
      avatar: avatarUrl(bot, peer, avatar),
      last: { text: row.content.slice(0, 200), at, from },
      pausedUntil: paused.get(key) ?? null,
      asked: asked.get(key),
      waiting,
      waitingSince: waiting === 'new' ? at : waiting ? mark!.at : null,
      mood: waiting === 'upset' ? moods?.get(row.peer_id) : undefined,
    });
  }
  if (!said) return [...threads.values()];
  return [...threads.entries()].flatMap(([key, thread]) => {
    const found = said.get(key);
    const tag = thread.type === 'contact' ? tagged?.get(thread.id) : undefined;
    return found || tag || [thread.name, thread.nick].some((x) => x.toLowerCase().includes(words.toLowerCase())) || thread.id.toLowerCase() === words.toLowerCase() ? [{ ...thread, found, tag }] : [];
  });
}
