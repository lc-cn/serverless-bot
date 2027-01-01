import { randomBytes } from 'node:crypto';
import { openString, sealString } from '@/lib/crypto/secret-box';
import { db } from '@/lib/data-layer';
import { generateId } from '@/lib/shared/utils';
import { cancelOutgoing, deleteOutgoing, insertIgnore } from './outbox';
import { configDefaults, configSchema, type NoticeConfig, type NoticeItem, type NoticeKind } from './settings';
import { publicTarget, type PublicTarget, type Target } from './targets';

/** 自动消息的设置和运行状态。notices 会进缓存，只在主人改时写；经常写的放在 notice_state 和 notice_events */

export type Notice = {
  id: string;
  botId: string;
  ownerId: string;
  name: string;
  kind: NoticeKind;
  enabled: boolean;
  /** 管理员停掉的 */
  stopped: boolean;
  words: string[];
  config: NoticeConfig;
  targets: Target[];
  createdAt: number;
  updatedAt: number;
};
/** 给页面看的，收件人里不带地址，也没有钥匙 */
export type PublicNotice = Omit<Notice, 'targets'> & { targets: PublicTarget[] };
export const publicNotice = (notice: Notice): PublicNotice => ({ ...notice, targets: notice.targets.map(publicTarget) });

const SECRET = 'notice-secret';
const parse = <T>(json: unknown, fallback: T): T => {
  try {
    return (JSON.parse(String(json)) as T) ?? fallback;
  } catch {
    return fallback;
  }
};

function toNotice(row: Record<string, unknown>): Notice {
  const kind = row.kind as NoticeKind;
  const saved = parse<{ words?: string[]; config?: unknown }>(row.config_json, {});
  return {
    id: String(row.id),
    botId: String(row.bot_id),
    ownerId: String(row.owner_id),
    name: String(row.name),
    kind,
    enabled: Number(row.enabled) === 1,
    stopped: Number(row.stopped) === 1,
    words: saved.words ?? [],
    config: configSchema(kind).safeParse(saved.config).data ?? configDefaults(kind),
    targets: parse<Target[]>(row.targets_json, []),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export async function getNotice(id: string): Promise<Notice | null> {
  const row = await db.queryOne<Record<string, unknown>>('SELECT * FROM notices WHERE id = ?', [id]);
  return row && toNotice(row);
}

/** 主人自己的；别人的按不存在处理 */
export async function getNoticeForUser(id: string, ownerId: string): Promise<Notice | null> {
  const notice = await getNotice(id);
  return notice?.ownerId === ownerId ? notice : null;
}

export async function listNotices(ownerId: string): Promise<Notice[]> {
  return (await db.query<Record<string, unknown>>('SELECT * FROM notices WHERE owner_id = ? ORDER BY created_at DESC', [ownerId])).map(toNotice);
}

const configJson = ({ words, config }: Notice) => JSON.stringify({ words, config });
const newSecret = () => sealString(randomBytes(32).toString('base64url'), SECRET);

export async function insertNotice(notice: Notice): Promise<void> {
  await db.execute(
    'INSERT INTO notices (id, bot_id, owner_id, name, kind, enabled, stopped, config_json, targets_json, secret_enc, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)',
    [notice.id, notice.botId, notice.ownerId, notice.name, notice.kind, notice.enabled ? 1 : 0, configJson(notice), JSON.stringify(notice.targets), notice.kind === 'hook' ? newSecret() : null, notice.createdAt, notice.updatedAt],
  );
  await db.execute(`${insertIgnore()} INTO notice_state (notice_id) VALUES (?)`, [notice.id]);
}

export const newNoticeId = () => `notice_${generateId()}`;

/** stopped 不在这里改，主人打不开管理员停掉的 */
export async function updateNotice(before: Notice, next: Notice): Promise<void> {
  const { changes } = await db.execute('UPDATE notices SET bot_id = ?, name = ?, enabled = ?, config_json = ?, targets_json = ?, updated_at = ? WHERE id = ? AND owner_id = ?', [
    next.botId,
    next.name,
    next.enabled ? 1 : 0,
    configJson(next),
    JSON.stringify(next.targets),
    next.updatedAt,
    next.id,
    next.ownerId,
  ]);
  if (!changes) throw new Error('notice was not saved');
  // 换了收件人或机器人、停用了：排好没发的不再发。只改名字不影响
  if (!next.enabled || before.botId !== next.botId || JSON.stringify(before.targets) !== JSON.stringify(next.targets)) await cancelPending(next.id, next.enabled ? 'edited' : 'disabled');
  // 换了网站或重新打开：从现在开始算新的
  if (next.enabled && (!before.enabled || JSON.stringify(before.config) !== JSON.stringify(next.config))) await resetState(next.id);
}

/** 没发的都不再发，包括还没合并的 */
export async function cancelPending(id: string, reason: string): Promise<void> {
  await db.execute("UPDATE notice_events SET outgoing_id = '-' WHERE notice_id = ? AND outgoing_id IS NULL", [id]);
  await cancelOutgoing({ kind: 'notice', id }, reason);
}

export async function resetState(id: string): Promise<void> {
  await db.execute(`${insertIgnore()} INTO notice_state (notice_id) VALUES (?)`, [id]);
  await db.execute('UPDATE notice_state SET next_check_at = 0, etag = NULL, last_modified = NULL, seen_json = NULL, fail_count = 0, failing_since = NULL, problem = NULL WHERE notice_id = ?', [id]);
}

export async function deleteNotice(id: string): Promise<void> {
  await db.execute('DELETE FROM notices WHERE id = ?', [id]);
  for (const table of ['notice_events', 'notice_state']) await db.execute(`DELETE FROM ${table} WHERE notice_id = ?`, [id]);
  await deleteOutgoing({ kind: 'notice', id });
}

/** 接收地址里的钥匙。只给主人看，收消息时用 secretEquals 比 */
export async function noticeSecret(id: string): Promise<string | null> {
  const row = await db.queryOne<{ secret_enc: string | null }>('SELECT secret_enc FROM notices WHERE id = ?', [id]);
  return row?.secret_enc ? openString(row.secret_enc, SECRET) : null;
}

/** 换一个地址：旧的马上失效，没发的也不发，可能就是别人乱发来的 */
export async function rotateSecret(id: string): Promise<string | null> {
  await db.execute("UPDATE notices SET secret_enc = ? WHERE id = ? AND kind = 'hook'", [newSecret(), id]);
  await cancelPending(id, 'rotated');
  return noticeSecret(id);
}

export type NoticeState = { problem: string | null; lastOkAt: number | null; dropped: number; droppedAt: number | null };

export async function listStates(ownerId: string): Promise<Map<string, NoticeState>> {
  const rows = await db.query<Record<string, unknown>>('SELECT s.* FROM notice_state s JOIN notices n ON n.id = s.notice_id WHERE n.owner_id = ?', [ownerId]);
  const num = (x: unknown) => (x == null ? null : Number(x));
  return new Map(rows.map((r) => [String(r.notice_id), { problem: r.problem == null ? null : String(r.problem), lastOkAt: num(r.last_ok_at), dropped: Number(r.dropped), droppedAt: num(r.dropped_at) }]));
}

const DAY_MS = 24 * 60 * 60_000;
/** 来得太多没收下的记个数，列表上写出来。隔了一天重新数 */
export async function noteDropped(id: string, count = 1, now = Date.now()): Promise<void> {
  await db.execute('UPDATE notice_state SET dropped = CASE WHEN dropped_at IS NULL OR dropped_at < ? THEN ? ELSE dropped + ? END, dropped_at = ? WHERE notice_id = ?', [now - DAY_MS, count, count, now, id]);
}

// ---------- 收到的 ----------

/** raw：原文，只用来让主人看收到了哪些项，最多 16 KB */
export type Payload = { items: NoticeItem[]; more?: number; raw?: string };
const MAX_RAW = 16 * 1024;
const MAX_ITEMS = 50;
const MAX_FIELD = 1000;
const sealOf = (noticeId: string) => `notice-event:${noticeId}`;

/** 一件事里的文字也有上限，不然一条就能占很多地方 */
const trimmed = (item: NoticeItem): NoticeItem => ({
  title: String(item.title ?? '').slice(0, MAX_FIELD),
  ...(item.url ? { url: String(item.url).slice(0, MAX_FIELD) } : {}),
  ...(item.lines?.length ? { lines: item.lines.slice(0, 30).map((l) => ({ ...(l.label ? { label: String(l.label).slice(0, MAX_FIELD) } : {}), value: String(l.value).slice(0, MAX_FIELD), ...(l.personal ? { personal: true } : {}) })) } : {}),
});

/** 存一件事；已经存过的返回原来那行，isNew 是 false。没存进去时抛出，不能当成收下了 */
export async function saveEvent(noticeId: string, key: string, { items, more, raw }: Payload): Promise<{ id: string; isNew: boolean; outgoingId: string | null }> {
  const id = generateId();
  const kept = items.slice(0, MAX_ITEMS).map(trimmed);
  const payload: Payload = { items: kept, more: (more ?? 0) + items.length - kept.length, ...(raw ? { raw: Buffer.from(raw).subarray(0, MAX_RAW).toString() } : {}) };
  await db.execute(`${insertIgnore()} INTO notice_events (id, notice_id, event_key, payload_enc, created_at) VALUES (?, ?, ?, ?, ?)`, [id, noticeId, key.slice(0, 128), sealString(JSON.stringify(payload), sealOf(noticeId)), Date.now()]);
  const row = await db.queryOne<{ id: string; outgoing_id: string | null }>('SELECT id, outgoing_id FROM notice_events WHERE notice_id = ? AND event_key = ?', [noticeId, key.slice(0, 128)]);
  if (!row) throw new Error('notice event was not saved');
  if (row.id === id) await trimEvents(noticeId).catch((e) => console.warn('[notices] trim failed', { noticeId }, String(e).slice(0, 120)));
  return { id: row.id, isNew: row.id === id, outgoingId: row.outgoing_id };
}

export type NoticeEvent = { id: string; at: number; outgoingId: string | null } & Payload;

function toEvent(row: Record<string, unknown>): NoticeEvent {
  let payload: Payload = { items: [] };
  try {
    payload = JSON.parse(openString(String(row.payload_enc), sealOf(String(row.notice_id)))) as Payload;
  } catch {
    console.error('[notices] cannot read a saved event', { id: String(row.id) });
  }
  return { id: String(row.id), at: Number(row.created_at), outgoingId: row.outgoing_id == null ? null : String(row.outgoing_id), ...payload };
}

export const KEEP_EVENTS = 50;

/** 最近收到的，新的在前 */
export async function listEvents(noticeId: string, limit = KEEP_EVENTS): Promise<NoticeEvent[]> {
  return (await db.query<Record<string, unknown>>(`SELECT * FROM notice_events WHERE notice_id = ? ORDER BY created_at DESC, id DESC LIMIT ${Math.min(KEEP_EVENTS, Math.max(1, Math.floor(limit)))}`, [noticeId])).map(toEvent);
}

/** 合并进这条消息的，先来的在前 */
export async function eventsOf(outgoingId: string): Promise<NoticeEvent[]> {
  return (await db.query<Record<string, unknown>>('SELECT * FROM notice_events WHERE outgoing_id = ? ORDER BY created_at, id LIMIT 500', [outgoingId])).map(toEvent);
}

/** 还没写进消息里的不能删 */
const WRITTEN = "outgoing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM outgoing o WHERE o.id = notice_events.outgoing_id AND o.status IN ('open', 'filling'))";

/** 主人点了“删掉收到的内容”。排着没发的也不发 */
export async function forgetEvents(noticeId: string): Promise<void> {
  await cancelPending(noticeId, 'erased');
  await db.execute('DELETE FROM notice_events WHERE notice_id = ?', [noticeId]);
  await deleteOutgoing({ kind: 'notice', id: noticeId });
}

/** 每条只留最新的 50 件 */
async function trimEvents(noticeId: string): Promise<void> {
  const oldest = await db.queryOne<{ created_at: number }>(`SELECT created_at FROM notice_events WHERE notice_id = ? ORDER BY created_at DESC LIMIT 1 OFFSET ${KEEP_EVENTS}`, [noticeId]);
  if (oldest) await db.execute(`DELETE FROM notice_events WHERE notice_id = ? AND created_at <= ? AND ${WRITTEN}`, [noticeId, Number(oldest.created_at)]);
}

/** 收到的内容最多留 7 天 */
export async function purgeNoticeEvents(now = Date.now()): Promise<void> {
  await db.execute('DELETE FROM notice_events WHERE created_at < ?', [now - 7 * DAY_MS]);
}

// ---------- 管理员 ----------

export type AdminNotice = Pick<Notice, 'id' | 'name' | 'kind' | 'enabled' | 'stopped' | 'ownerId' | 'createdAt'> & { owner: string; botName: string };

/** 最近建的。不含内容、收件人和地址 */
export async function listForAdmin(limit = 200): Promise<AdminNotice[]> {
  const rows = await db.query<Record<string, unknown>>(
    `SELECT n.id, n.name, n.kind, n.enabled, n.stopped, n.owner_id, n.created_at, u.email, u.name AS user_name, b.name AS bot_name
     FROM notices n JOIN users u ON u.id = n.owner_id JOIN bots b ON b.id = n.bot_id ORDER BY n.created_at DESC LIMIT ${Math.floor(limit)}`,
  );
  return rows.map((r) => ({
    id: String(r.id),
    name: String(r.name),
    kind: r.kind as NoticeKind,
    enabled: Number(r.enabled) === 1,
    stopped: Number(r.stopped) === 1,
    ownerId: String(r.owner_id),
    createdAt: Number(r.created_at),
    owner: String(r.email || r.user_name || r.owner_id),
    botName: String(r.bot_name),
  }));
}

export async function stopNotice(id: string, stopped: boolean): Promise<boolean> {
  const { changes } = await db.execute('UPDATE notices SET stopped = ? WHERE id = ?', [stopped ? 1 : 0, id]);
  if (changes && stopped) await cancelPending(id, 'stopped');
  return changes > 0;
}
