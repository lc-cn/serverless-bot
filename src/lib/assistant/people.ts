import { createHash } from 'node:crypto';
import { getBotSettings } from '@/lib/bots/bot-settings';
import { db } from '@/lib/data-layer';
import { isMissingTable } from '@/lib/groups/missing-tables';
import { deleteOutgoing } from '@/lib/notices/outbox';
import { generateId } from '@/lib/shared/utils';
import type { BotConfig } from '@/types';
import { open, seal } from './seal';

/** 助手是谁的。只有在网页上确认过“是我”的账号才有一行 */

export type Person = {
  id: string;
  botId: string;
  ownerId: string;
  /** 连的时候是哪个机器人账号，见 accountOf */
  account: string;
  peerId: string;
  role: 'owner';
  name: string;
  timezone: string;
  prefs: Record<string, unknown>;
  /** 空的还没同意，什么都不存，也不发给 AI */
  agreedAt: number | null;
  state: string;
  createdAt: number;
};

const sealOf = (id: string) => `person:${id}`;

function toPerson(row: Record<string, unknown>): Person {
  const id = String(row.id);
  let prefs: Person['prefs'] = {};
  try {
    prefs = JSON.parse(String(row.prefs_json)) ?? {};
  } catch {
    // 坏了就用默认的
  }
  return {
    id,
    botId: String(row.bot_id),
    ownerId: String(row.owner_id),
    account: String(row.account),
    peerId: String(row.peer_id),
    role: 'owner',
    name: open(row.name_enc, sealOf(id)) ?? '',
    timezone: String(row.timezone),
    prefs,
    agreedAt: row.agreed_at == null ? null : Number(row.agreed_at),
    state: String(row.state),
    createdAt: Number(row.created_at),
  };
}

/** 刚升级、还没执行数据库迁移时当没开，其他错误照常抛出 */
export const orMissing = <T>(work: Promise<T>, none: T): Promise<T> =>
  work.catch((e) => {
    if (isMissingTable(e)) return none;
    throw e;
  });

/**
 * 平台上是哪个机器人账号。换了 token 但还是同一个机器人的不变；换成别的机器人以后，原来的人要重新连。
 * LINE 从设置里看不出来，当成没换
 */
export function accountOf({ platform, config }: Pick<BotConfig, 'platform' | 'config'>): string {
  const text = (key: string) => String(config[key] ?? '').trim();
  const id = platform === 'telegram' ? text('accessToken').split(':')[0] : platform === 'qq' ? text('appId') : platform === 'discord' ? text('publicKey') : '';
  return `${platform}:${createHash('sha256').update(id).digest('hex').slice(0, 32)}`;
}

/** 机器人还是他的，也还是那个账号 */
export const stillTheirs = (person: Person, bot: Pick<BotConfig, 'platform' | 'config' | 'ownerId'>): boolean =>
  person.state === 'active' && person.ownerId === bot.ownerId && person.account === accountOf(bot);

/** 机器人还选着“自己用” */
export const isOn = async (botId: string): Promise<boolean> => (await getBotSettings(botId)).uses.includes('self');

export async function getPerson(id: string): Promise<Person | null> {
  const row = await db.queryOne<Record<string, unknown>>('SELECT * FROM assistant_people WHERE id = ?', [id]);
  return row && toPerson(row);
}

export async function findPerson(botId: string, peerId: string): Promise<Person | null> {
  const row = await db.queryOne<Record<string, unknown>>('SELECT * FROM assistant_people WHERE bot_id = ? AND peer_id = ?', [botId, peerId]);
  return row && toPerson(row);
}

/** 这个主人在这个机器人上连的账号 */
export async function personOfOwner(botId: string, ownerId: string): Promise<Person | null> {
  const row = await db.queryOne<Record<string, unknown>>("SELECT * FROM assistant_people WHERE bot_id = ? AND owner_id = ? AND role = 'owner' ORDER BY created_at LIMIT 1", [botId, ownerId]);
  return row && toPerson(row);
}

/** 用助手的人不是客户：群发、客户名单里都去掉 */
export async function assistantPeers(botIds: string[]): Promise<Set<string>> {
  if (!botIds.length) return new Set();
  const rows = await orMissing(db.query<{ bot_id: string; peer_id: string }>(`SELECT bot_id, peer_id FROM assistant_people WHERE bot_id IN (${botIds.map(() => '?').join(', ')})`, botIds), []);
  return new Set(rows.map((r) => `${r.bot_id}\n${r.peer_id}`));
}

/**
 * 主人在网页上点了“是我”。以前连过别的账号的换成这个，要做的和记下的都还在，只清掉对话；
 * moved 是换下来的那个账号，要告诉他一声。以前的主人留下的整个删掉
 */
export async function connectPerson(bot: BotConfig, ownerId: string, { peerId, name, timezone }: { peerId: string; name: string; timezone: string }): Promise<{ person: Person; moved: string | null }> {
  const others = await db.query<{ id: string }>('SELECT id FROM assistant_people WHERE bot_id = ? AND owner_id <> ?', [bot.id, ownerId]);
  for (const { id } of others) await deletePerson(id);
  const old = await personOfOwner(bot.id, ownerId);
  const id = old?.id ?? `p${generateId()}`;
  const named = seal(name, sealOf(id));
  const account = accountOf(bot);
  if (old) {
    await db.execute("UPDATE assistant_people SET account = ?, peer_id = ?, name_enc = ?, state = 'active' WHERE id = ?", [account, peerId, named, id]);
    if (old.peerId !== peerId) await forgetTalk(id);
  } else {
    await db.execute("INSERT INTO assistant_people (id, bot_id, owner_id, account, peer_id, role, name_enc, timezone, prefs_json, state, created_at) VALUES (?, ?, ?, ?, ?, 'owner', ?, ?, '{}', 'active', ?)", [id, bot.id, ownerId, account, peerId, named, timezone, Date.now()]);
  }
  const person = await getPerson(id);
  if (!person) throw new Error('assistant person was not saved');
  return { person, moved: old && old.peerId !== peerId && old.account === account ? old.peerId : null };
}

export const agree = async (id: string): Promise<void> => void (await db.execute('UPDATE assistant_people SET agreed_at = ? WHERE id = ? AND agreed_at IS NULL', [Date.now(), id]));

/** 浏览器报上来的时区认不认识 */
export function isTimeZone(zone: string): boolean {
  try {
    return Boolean(zone && new Intl.DateTimeFormat('en', { timeZone: zone }));
  } catch {
    return false;
  }
}

/** 改时区或别的习惯。prefs 里没写的不动 */
export async function updatePerson(person: Person, { timezone, prefs }: { timezone?: string; prefs?: Person['prefs'] }): Promise<void> {
  await db.execute('UPDATE assistant_people SET timezone = ?, prefs_json = ? WHERE id = ?', [timezone ?? person.timezone, JSON.stringify({ ...person.prefs, ...prefs }), person.id]);
}

async function forgetTalk(personId: string, except = ''): Promise<void> {
  await db.execute('DELETE FROM assistant_asks WHERE person_id = ?', [personId]);
  await db.execute('DELETE FROM assistant_turns WHERE person_id = ? AND event_id <> ?', [personId, except]);
}

/** 要做的、记下的、对话和排着没发的都删掉，账号还连着。except：正在处理的这条消息先留着，断了才能接着删完 */
export async function wipePerson(personId: string, except = ''): Promise<void> {
  await db.execute('DELETE FROM assistant_items WHERE person_id = ?', [personId]);
  await deleteOutgoing({ kind: 'assistant', id: personId });
  await forgetTalk(personId, except);
}

/** 不靠数据库的级联删除：有的数据库没打开外键 */
export async function deletePerson(personId: string): Promise<void> {
  await wipePerson(personId);
  await db.execute('DELETE FROM assistant_people WHERE id = ?', [personId]);
}

/** 删机器人之前先删干净 */
export async function deleteAssistant(botId: string): Promise<void> {
  const rows = await orMissing(db.query<{ id: string }>('SELECT id FROM assistant_people WHERE bot_id = ?', [botId]), []);
  for (const { id } of rows) await deletePerson(id);
  await orMissing(db.execute('DELETE FROM assistant_links WHERE bot_id = ?', [botId]), { changes: 0 });
}
