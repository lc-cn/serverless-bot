import { assistantPeers } from '@/lib/assistant/people';
import { clock, csvRow } from '@/lib/chat/export';
import { avatarUrl, keyOfPeer, lookOfPeers } from '@/lib/chat/peer-name';
import { db } from '@/lib/data-layer';
import { apiMessage } from '@/lib/i18n/api-message';
import { FIELD_KEYS } from './fields';
import type { CustomerField } from './profile';

type Bot = { id: string; name: string; platform: string };

/** 从网址里来的条件；都空着就是所有私聊过的人 */
export type CustomerFilter = {
  /** 名字、资料、标签、备注里有这些字，或编号就是它 */
  q?: string;
  bot?: string;
  tag?: string;
  /** 只要留过电话、地址这些资料的 */
  detailsOnly?: boolean;
};

type Person = {
  bot: Bot;
  peerId: string;
  /** 最近一次说话；聊天记录已经删掉的为空 */
  lastAt: number | null;
  remark: string;
  fields: CustomerField[];
  tags: string[];
  note: string;
};
export type CustomerRow = Person & { name: string; nick: string; unnamed: boolean; avatar: string | null };

export const CUSTOMERS_PER_PAGE = 50;
const AT_ONCE = 1000;
const marks = (list: unknown[]) => list.map(() => '?').join(', ');
const keyOf = (botId: string, peerId: string) => `${botId}\n${peerId}`;

/** 一行写坏了不影响别的客户 */
function readFields(json: string): CustomerField[] {
  try {
    const fields: unknown = JSON.parse(json);
    return Array.isArray(fields) ? fields.filter((f): f is CustomerField => typeof f?.key === 'string' && typeof f.value === 'string') : [];
  } catch {
    return [];
  }
}

/** 私聊过的人，加上主人记过资料的人，最近说过话的在前 */
async function loadPeople(bots: Bot[]): Promise<Person[]> {
  if (bots.length === 0) return [];
  const ids = bots.map((b) => b.id);
  const byId = new Map(bots.map((b) => [b.id, b]));
  const [talked, profiles, tags, helped] = await Promise.all([
    // 一个机器人查一次、带上平台，才能只读索引（idx_messages_thread），不翻每一条消息
    Promise.all(
      bots.map((bot) =>
        db.query<{ bot_id: string; peer_id: string; last_at: string }>(
          `SELECT bot_id, peer_id, MAX(created_at) AS last_at FROM messages
           WHERE bot_id = ? AND platform = ? AND peer_type = 'contact' AND role = 'user' AND peer_id <> '' GROUP BY bot_id, peer_id`,
          [bot.id, bot.platform],
        ),
      ),
    ),
    db.query<{ bot_id: string; peer_id: string; remark: string; fields_json: string; note: string }>(
      `SELECT bot_id, peer_id, remark, fields_json, note FROM customer_profiles
       WHERE bot_id IN (${marks(ids)}) AND (remark <> '' OR note <> '' OR fields_json <> '[]')`,
      ids,
    ),
    db.query<{ bot_id: string; peer_id: string; tag: string }>(`SELECT bot_id, peer_id, tag FROM customer_tags WHERE bot_id IN (${marks(ids)}) ORDER BY tag`, ids),
    // 用助手的是主人自己，不是客户
    assistantPeers(ids),
  ]);
  const people = new Map<string, Person>();
  const of = (botId: string, peerId: string) => {
    const key = keyOf(botId, peerId);
    let person = people.get(key);
    if (!person) people.set(key, (person = { bot: byId.get(botId)!, peerId, lastAt: null, remark: '', fields: [], tags: [], note: '' }));
    return person;
  };
  for (const x of talked.flat()) of(x.bot_id, x.peer_id).lastAt = new Date(x.last_at).getTime();
  for (const x of profiles) Object.assign(of(x.bot_id, x.peer_id), { remark: x.remark, note: x.note, fields: readFields(x.fields_json) });
  for (const x of tags) of(x.bot_id, x.peer_id).tags.push(x.tag);
  for (const key of helped) people.delete(key);
  return [...people.values()].sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0));
}

/** 平台上的名字里有这些字的人 */
async function named(bots: Bot[], words: string): Promise<Set<string>> {
  const rows = await db.query<{ bot_id: string; peer_id: string; name: string | null }>(
    `SELECT bot_id, peer_id, name FROM contacts WHERE bot_id IN (${marks(bots)})`,
    bots.map((b) => b.id),
  );
  // SQLite 的 LOWER 只认英文字母，在这里比
  return new Set(rows.filter((r) => r.name?.toLowerCase().includes(words)).map((r) => keyOf(r.bot_id, r.peer_id)));
}

/** bots 必须是当前用户能看的那些 */
export async function findCustomers(bots: Bot[], filter: CustomerFilter): Promise<{ people: Person[]; tags: string[]; anyone: boolean }> {
  const all = await loadPeople(bots);
  const inBot = filter.bot ? all.filter((p) => p.bot.id === filter.bot) : all;
  const tags = new Map<string, number>();
  for (const p of inBot) for (const tag of p.tags) tags.set(tag, (tags.get(tag) ?? 0) + 1);
  const words = filter.q?.trim().toLowerCase() ?? '';
  const byName = words ? await named(bots, words) : null;
  const tag = filter.tag?.toLowerCase();
  const people = inBot.filter(
    (p) =>
      (!filter.detailsOnly || p.fields.length > 0) &&
      (!tag || p.tags.some((x) => x.toLowerCase() === tag)) &&
      (!byName ||
        byName.has(keyOf(p.bot.id, p.peerId)) ||
        p.peerId.toLowerCase() === words ||
        [p.remark, p.note, ...p.tags, ...p.fields.map((f) => f.value)].some((x) => x.toLowerCase().includes(words))),
  );
  return { people, tags: [...tags].sort((a, b) => b[1] - a[1]).map(([x]) => x), anyone: all.length > 0 };
}

/** 补上名字和头像 */
export async function withNames(people: Person[], locale: string): Promise<CustomerRow[]> {
  const looks = new Map<string, Awaited<ReturnType<typeof lookOfPeers>>>();
  const bots = new Map(people.map((p) => [p.bot.id, p.bot]));
  for (const bot of bots.values()) {
    const peers = people.filter((p) => p.bot.id === bot.id).map((p) => ({ type: 'contact' as const, id: p.peerId }));
    looks.set(bot.id, await lookOfPeers(bot, peers, locale));
  }
  return people.map((p) => {
    const peer = { type: 'contact' as const, id: p.peerId };
    const look = looks.get(p.bot.id)!.get(keyOfPeer(peer))!;
    return { ...p, ...look, avatar: avatarUrl(p.bot, peer, look.avatar) };
  });
}

/** 自己加的项目的名称 */
export const customLabel = (field: Pick<CustomerField, 'key' | 'label'>) => field.label || field.key.replace(/^custom:/, '');

/** 筛出来的人，每人一行；自己加的项目各占一列 */
export async function* exportCustomers(people: Person[], timeZone: string, locale: string): AsyncGenerator<string> {
  const word = (key: string) => apiMessage(`customers.${key}`, {}, locale);
  const extra = [...new Set(people.flatMap((p) => p.fields.filter((f) => f.key.startsWith('custom:')).map(customLabel)))];
  const time = clock(timeZone);
  const heads = await Promise.all(['name', ...FIELD_KEYS, 'tags', 'note', 'lastAt', 'bot', 'nick', 'id'].map(word));
  const fixed = 1 + FIELD_KEYS.length;
  // 开头的标记让 Excel 认出是 UTF-8，不然中文是乱码
  yield `\uFEFF${csvRow([...heads.slice(0, fixed), ...extra, ...heads.slice(fixed)])}`;
  for (let i = 0; i < people.length; i += AT_ONCE) {
    const rows = await withNames(people.slice(i, i + AT_ONCE), locale);
    yield rows
      .map((p) => {
        const value = (key: string) => p.fields.find((f) => f.key === key)?.value ?? '';
        const custom = (label: string) => p.fields.filter((f) => f.key.startsWith('custom:') && customLabel(f) === label).map((f) => f.value).join('、');
        return csvRow([p.name, ...FIELD_KEYS.map(value), ...extra.map(custom), p.tags.join('、'), p.note, p.lastAt ? time(p.lastAt) : '', p.bot.name, p.nick, p.peerId]);
      })
      .join('');
  }
}
