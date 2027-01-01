import { z } from 'zod';
import { db } from '@/lib/data-layer';
import { getSqlDialect } from '@/lib/database/sql-dialect';
import { FIELD_KEYS } from './fields';
import { findContact, leftContact } from './text';

/** 私聊里的一个人：主人记的资料、标签、备注。备注名和备注只给主人看，不能放进发给对方的话里 */

export const CUSTOMER_LIMITS = { fields: 30, tags: 20, tagChars: 20, valueChars: 300, noteChars: 2000, remarkChars: 40 } as const;

const FieldSchema = z.object({
  key: z.union([z.enum(FIELD_KEYS), z.string().regex(/^custom:.{1,40}$/u)]),
  /** 自己加的项目的名称，固定的几项按界面语言显示 */
  label: z.string().trim().max(40).default(''),
  /** 空表示去掉这一项 */
  value: z.string().trim().max(CUSTOMER_LIMITS.valueChars),
});
export type CustomerField = z.infer<typeof FieldSchema> & {
  /** owner 主人填的；bot 机器人问到的；ai 从聊天里认出来、主人点了存下的 */
  source: 'owner' | 'bot' | 'ai';
};

const Tag = z.string().trim().min(1).max(CUSTOMER_LIMITS.tagChars);

export const CustomerChangeSchema = z.object({
  remark: z.string().trim().max(CUSTOMER_LIMITS.remarkChars).optional(),
  note: z.string().trim().max(CUSTOMER_LIMITS.noteChars).optional(),
  field: FieldSchema.extend({ source: z.enum(['owner', 'ai']).default('owner') }).optional(),
  addTag: Tag.optional(),
  removeTag: Tag.optional(),
  /** 聊天里认出来、主人说不用存的内容，不再提 */
  ignore: z.string().trim().min(1).max(CUSTOMER_LIMITS.valueChars).optional(),
});
export type CustomerChange = z.infer<typeof CustomerChangeSchema>;

export type CustomerProfile = {
  remark: string;
  fields: CustomerField[];
  tags: string[];
  note: string;
  summary: string;
  summaryAt: number;
  ignored: string[];
};

type Row = { remark: string; fields_json: string; ignored_json: string; note: string; summary: string; summary_at: number };

export async function getProfile(botId: string, peerId: string): Promise<CustomerProfile> {
  const [row, tags] = await Promise.all([
    db.queryOne<Row>('SELECT remark, fields_json, ignored_json, note, summary, summary_at FROM customer_profiles WHERE bot_id = ? AND peer_id = ?', [
      botId,
      peerId,
    ]),
    db.query<{ tag: string }>('SELECT tag FROM customer_tags WHERE bot_id = ? AND peer_id = ? ORDER BY tag', [botId, peerId]),
  ]);
  return {
    remark: row?.remark ?? '',
    fields: row ? JSON.parse(row.fields_json) : [],
    ignored: row ? JSON.parse(row.ignored_json) : [],
    tags: tags.map((x) => x.tag),
    note: row?.note ?? '',
    summary: row?.summary ?? '',
    summaryAt: Number(row?.summary_at ?? 0),
  };
}

const insertNew = () => (getSqlDialect() === 'mysql' ? 'INSERT IGNORE' : 'INSERT OR IGNORE');

const ensureRow = (botId: string, peerId: string) =>
  db.execute(
    `${insertNew()} INTO customer_profiles (bot_id, peer_id, remark, fields_json, ignored_json, note, summary, mood, updated_at)
     VALUES (?, ?, '', '[]', '[]', '', '', '', ?)`,
    [botId, peerId, Date.now()],
  );

type Column = 'remark' | 'note' | 'summary' | 'summary_at' | 'mood' | 'mood_at';

async function setColumns(botId: string, peerId: string, values: Partial<Record<Column, string | number>>): Promise<void> {
  await ensureRow(botId, peerId);
  const columns = Object.keys(values) as Column[];
  await db.execute(`UPDATE customer_profiles SET ${columns.map((c) => `${c} = ?, `).join('')}updated_at = ? WHERE bot_id = ? AND peer_id = ?`, [
    ...columns.map((c) => values[c]!),
    Date.now(),
    botId,
    peerId,
  ]);
}

/** 读出、修改、写回一列 JSON；同时有别的修改时重新来，不互相覆盖。edit 返回 null 表示不用改 */
async function editJson<T>(botId: string, peerId: string, column: 'fields_json' | 'ignored_json', edit: (items: T[]) => T[] | null): Promise<boolean> {
  await ensureRow(botId, peerId);
  for (let i = 0; i < 5; i++) {
    const row = await db.queryOne<{ value: string }>(`SELECT ${column} AS value FROM customer_profiles WHERE bot_id = ? AND peer_id = ?`, [botId, peerId]);
    if (!row) return false;
    const next = edit(JSON.parse(row.value));
    if (!next) return false;
    const value = JSON.stringify(next);
    if (value === row.value) return true;
    const { changes } = await db.execute(
      `UPDATE customer_profiles SET ${column} = ?, updated_at = ? WHERE bot_id = ? AND peer_id = ? AND ${column} = ?`,
      [value, Date.now(), botId, peerId, row.value],
    );
    if (changes === 1) return true;
  }
  throw new Error('customer profile is busy');
}

/** 填一项资料，空的值表示去掉。机器人问到的不盖掉主人填过的，也不会用空值清掉原来的；没有存时返回 false */
export const setField = (botId: string, peerId: string, field: CustomerField): Promise<boolean> =>
  editJson<CustomerField>(botId, peerId, 'fields_json', (fields) => {
    const at = fields.findIndex((f) => f.key === field.key);
    if (field.source === 'bot' && (!field.value || (at >= 0 && fields[at].source === 'owner'))) return null;
    if (!field.value) return fields.filter((f) => f.key !== field.key);
    if (at >= 0) return fields.with(at, field);
    return fields.length < CUSTOMER_LIMITS.fields ? [...fields, field] : null;
  });

const CONTACTS = ['phone', 'email'] as const;
const ignoreValue = (botId: string, peerId: string, value: string) =>
  editJson<string>(botId, peerId, 'ignored_json', (old) => (old.includes(value) ? old : [...old, value].slice(-50)));

/** 对方在聊天里留了电话或邮箱，而资料里还空着：直接记下，名单里才找得到。已经有的不换 */
export async function noteContact(botId: string, peerId: string, text: string): Promise<void> {
  if (!findContact([text], { values: [], ignored: [] })) return;
  const { fields, ignored } = await getProfile(botId, peerId);
  const known = { values: fields.map((f) => f.value), ignored };
  for (const key of CONTACTS) {
    const value = fields.some((f) => f.key === key) ? null : leftContact(text, known, key);
    if (value) await setField(botId, peerId, { key, label: '', value, source: 'bot' });
  }
}

/** 标签或资料项到了上限时返回 false */
export async function saveProfile(botId: string, peerId: string, change: CustomerChange): Promise<boolean> {
  const { remark, note } = change;
  const texts = { ...(remark !== undefined && { remark }), ...(note !== undefined && { note }) };
  if (Object.keys(texts).length > 0) await setColumns(botId, peerId, texts);
  const { ignore } = change;
  if (ignore) await ignoreValue(botId, peerId, ignore);
  if (change.removeTag) await db.execute('DELETE FROM customer_tags WHERE bot_id = ? AND peer_id = ? AND LOWER(tag) = LOWER(?)', [botId, peerId, change.removeTag]);
  if (change.addTag && !(await addTag(botId, peerId, change.addTag))) return false;
  if (!change.field) return true;
  // 主人改掉或去掉的电话、邮箱，不再从聊天里认回来
  const { key, value } = change.field;
  const old = (await getProfile(botId, peerId)).fields.find((f) => f.key === key)?.value;
  if (old && old !== value && CONTACTS.some((x) => x === key)) await ignoreValue(botId, peerId, old);
  return setField(botId, peerId, change.field);
}

export async function addTag(botId: string, peerId: string, tag: string): Promise<boolean> {
  const { tags } = await getProfile(botId, peerId);
  if (tags.some((x) => x.toLowerCase() === tag.toLowerCase())) return true;
  if (tags.length >= CUSTOMER_LIMITS.tags) return false;
  await db.execute(`${insertNew()} INTO customer_tags (bot_id, peer_id, tag) VALUES (?, ?, ?)`, [botId, peerId, tag]);
  return true;
}

export const saveSummary = (botId: string, peerId: string, summary: string) =>
  setColumns(botId, peerId, { summary, summary_at: Date.now() });

/** 这个机器人用过的标签，用得多的在前 */
export async function listTags(botId: string): Promise<{ tag: string; people: number }[]> {
  const rows = await db.query<{ tag: string; people: number }>(
    'SELECT tag, COUNT(*) AS people FROM customer_tags WHERE bot_id = ? GROUP BY tag ORDER BY people DESC, tag',
    [botId],
  );
  return rows.map((r) => ({ tag: r.tag, people: Number(r.people) }));
}

/** 有其中任何一个标签的人 */
export async function peersWithTags(botId: string, tags: string[]): Promise<string[]> {
  if (tags.length === 0) return [];
  const rows = await db.query<{ peer_id: string }>(
    `SELECT DISTINCT peer_id FROM customer_tags WHERE bot_id = ? AND tag IN (${tags.map(() => '?').join(', ')})`,
    [botId, ...tags],
  );
  return rows.map((r) => r.peer_id);
}

/** 标签里有这些字的人，值是那个标签 */
export async function peersByTagText(botId: string, words: string): Promise<Map<string, string>> {
  const rows = await db.query<{ peer_id: string; tag: string }>("SELECT peer_id, tag FROM customer_tags WHERE bot_id = ? AND LOWER(tag) LIKE ? ESCAPE '!'", [
    botId,
    `%${words.toLowerCase().replaceAll(/[!%_]/g, '!$&')}%`,
  ]);
  return new Map(rows.map((r) => [r.peer_id, r.tag]));
}

/** 键是对方的编号。还没执行数据库迁移时没有这张表，按都没填处理 */
export async function listRemarks(botId: string): Promise<Map<string, string>> {
  const rows = await db
    .query<{ peer_id: string; remark: string }>("SELECT peer_id, remark FROM customer_profiles WHERE bot_id = ? AND remark <> ''", [botId])
    .catch(() => []);
  return new Map(rows.map((r) => [r.peer_id, r.remark]));
}

/** 平台没给名字的人留下的称呼 */
export async function listCallNames(botId: string): Promise<Map<string, string>> {
  const rows = await db.query<{ peer_id: string; fields_json: string }>("SELECT peer_id, fields_json FROM customer_profiles WHERE bot_id = ? AND fields_json LIKE '%callName%'", [botId]).catch(() => []);
  return new Map(rows.flatMap((r) => (JSON.parse(r.fields_json) as CustomerField[]).flatMap((f) => (f.key === 'callName' && f.value ? [[r.peer_id, f.value] as const] : []))));
}

/** 记下对方为什么着急；at 是引起它的那句话的时间 */
export const saveMood = (botId: string, peerId: string, mood: string, at: number) =>
  setColumns(botId, peerId, { mood: Array.from(mood).slice(0, 200).join(''), mood_at: at });

export async function listMoods(botId: string): Promise<Map<string, { why: string; at: number }>> {
  const rows = await db.query<{ peer_id: string; mood: string; mood_at: number }>(
    "SELECT c.peer_id, c.mood, c.mood_at FROM customer_profiles c JOIN waiting_chats w ON w.bot_id = c.bot_id AND w.peer_id = c.peer_id AND w.peer_type = 'contact' AND w.reason = 'upset' WHERE c.bot_id = ?",
    [botId],
  );
  return new Map(rows.map((r) => [r.peer_id, { why: r.mood, at: Number(r.mood_at) }]));
}

/** 聊天记录过期删掉后，根据那些聊天整理的内容也去掉。主人自己填的留着 */
export async function forgetOldTalk(botId: string, before: number): Promise<void> {
  await db.execute("UPDATE customer_profiles SET summary = '', summary_at = 0 WHERE bot_id = ? AND summary_at > 0 AND summary_at < ?", [botId, before]);
  await db.execute("UPDATE customer_profiles SET mood = '', mood_at = 0 WHERE bot_id = ? AND mood_at > 0 AND mood_at < ?", [botId, before]);
}

/** 隔了这么久再说话，算又来了一次 */
const VISIT_GAP_MS = 6 * 60 * 60 * 1000;

/** 来过几次，每次从什么时候开始、先说了什么。只看得到还留着的聊天记录 */
export async function listVisits(platform: string, botId: string, peerId: string): Promise<{ at: number; text: string }[]> {
  const rows = await db.query<{ content: string; created_at: string }>(
    `SELECT content, created_at FROM messages
     WHERE bot_id = ? AND platform = ? AND peer_type = 'contact' AND peer_id = ? AND role = 'user' ORDER BY created_at DESC LIMIT 2000`,
    [botId, platform, peerId],
  );
  const visits: { at: number; text: string }[] = [];
  let last = -Infinity;
  for (const row of rows.toReversed()) {
    const at = new Date(row.created_at).getTime();
    if (at - last > VISIT_GAP_MS) visits.push({ at, text: row.content.slice(0, 100) });
    last = at;
  }
  return visits;
}
