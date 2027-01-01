import { createHash, randomBytes } from 'node:crypto';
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
  /** 设过签名用的密钥 */
  signed: boolean;
  /** 接收地址是什么时候换的。这以前收到的不算接通 */
  addressAt?: number;
  createdAt: number;
  updatedAt: number;
};
/** 给页面看的，收件人里不带地址，也没有钥匙 */
export type PublicNotice = Omit<Notice, 'targets'> & { targets: PublicTarget[] };
export const publicNotice = (notice: Notice): PublicNotice => ({ ...notice, targets: notice.targets.map(publicTarget) });

const SECRET = 'notice-secret';
const SIGNING = 'notice-signing';
const parse = <T>(json: unknown, fallback: T): T => {
  try {
    return (JSON.parse(String(json)) as T) ?? fallback;
  } catch {
    return fallback;
  }
};

function toNotice(row: Record<string, unknown>): Notice {
  const kind = row.kind as NoticeKind;
  const saved = parse<{ words?: string[]; config?: unknown; addressAt?: number }>(row.config_json, {});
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
    signed: row.signing_enc != null,
    ...(saved.addressAt ? { addressAt: saved.addressAt } : {}),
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

const configJson = ({ words, config, addressAt }: Notice) => JSON.stringify({ words, config, addressAt });
const newSecret = () => sealString(randomBytes(32).toString('base64url'), SECRET);

export async function insertNotice(notice: Notice): Promise<void> {
  await db.execute(
    'INSERT INTO notices (id, bot_id, owner_id, name, kind, enabled, stopped, config_json, targets_json, secret_enc, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)',
    [notice.id, notice.botId, notice.ownerId, notice.name, notice.kind, notice.enabled ? 1 : 0, configJson(notice), JSON.stringify(notice.targets), notice.kind === 'hook' ? newSecret() : null, notice.createdAt, notice.updatedAt],
  );
  await resetState(notice);
}

export const newNoticeId = () => `notice_${generateId()}`;

/** stopped 不在这里改，主人打不开管理员停掉的 */
export async function updateNotice(before: Notice, next: Notice): Promise<void> {
  // 重新打开的先清掉以前见过的：中途断了，再点一次就好
  if (next.enabled && !before.enabled) await resetState(next, Date.now());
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
  // 换了网站：从现在开始算新的。这里断了的话，claimCheck 也认得出
  const other = JSON.stringify(before.config) !== JSON.stringify(next.config);
  if (other) {
    // 还是原来的网站：看过以后、保存以前照常查到的已经发过，不再发一遍
    const [was, is] = [before, next].map(({ config }) => ('source' in config ? config.source : null));
    const row = is && is === was && before.enabled ? await db.queryOne<{ last_ok_at: number | null }>('SELECT last_ok_at FROM notice_state WHERE notice_id = ?', [next.id]) : null;
    await resetState(next, Math.max(sinceConfirmed(next), Number(row?.last_ok_at ?? 0)));
  }
  // 换了收件人、机器人或网站，停用了：排好没发的不再发。只改名字不影响
  const moved = before.botId !== next.botId || JSON.stringify(before.targets) !== JSON.stringify(next.targets) || (next.kind === 'feed' && other);
  if (moved || !next.enabled) await cancelPending(next.id, moved ? 'edited' : 'disabled');
}

/** 没发的都不再发，包括还没合并的 */
export async function cancelPending(id: string, reason: string): Promise<void> {
  await db.execute("UPDATE notice_events SET outgoing_id = '-' WHERE notice_id = ? AND outgoing_id IS NULL", [id]);
  await cancelOutgoing({ kind: 'notice', id }, reason);
}

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const configHash = (notice: Notice) => hash(JSON.stringify(notice.config)).slice(0, 24);

const HOUR_MS = 60 * 60_000;
/** 刚确认过网站的，从确认时算起，那以后发的主人没看到过。隔久了的从现在算 */
function sinceConfirmed({ config }: Notice): number {
  const now = Date.now();
  const at = 'at' in config ? Number(config.at) : 0;
  return at > now - HOUR_MS && at < now ? at : now;
}

/** 忘掉网站上见过的，下次查的时候重新记。since 以后发的才算新的，记在 generation 里。正在查的那次写不进来 */
export async function resetState(notice: Notice, since = sinceConfirmed(notice)): Promise<void> {
  const { id } = notice;
  await db.execute(`${insertIgnore()} INTO notice_state (notice_id) VALUES (?)`, [id]);
  await db.execute('UPDATE notice_state SET generation = ?, next_check_at = 0, etag = NULL, last_modified = NULL, seen_json = NULL, fail_count = 0, failing_since = NULL, problem = NULL WHERE notice_id = ?', [`${configHash(notice)}:${randomBytes(6).toString('hex')}:${since}`, id]);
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
  const notice = await getNotice(id);
  if (!notice) return null;
  await db.execute("UPDATE notices SET secret_enc = ?, config_json = ? WHERE id = ? AND kind = 'hook'", [newSecret(), configJson({ ...notice, addressAt: Date.now() }), id]);
  await cancelPending(id, 'rotated');
  return noticeSecret(id);
}

/** 签名用的密钥，例如 GitHub 的 Secret。传 null 去掉 */
export const setSigning = async (id: string, secret: string | null): Promise<void> => void (await db.execute('UPDATE notices SET signing_enc = ? WHERE id = ?', [secret && sealString(secret, SIGNING), id]));

export async function noticeSigning(id: string): Promise<string | null> {
  const row = await db.queryOne<{ signing_enc: string | null }>('SELECT signing_enc FROM notices WHERE id = ?', [id]);
  return row?.signing_enc ? openString(row.signing_enc, SIGNING) : null;
}

// ---------- 查网站 ----------

/** 该查了的网站，先查等得最久的。停着的也在里面，由 whyInactive 判断 */
export async function dueChecks(now = Date.now(), limit = 200): Promise<string[]> {
  const rows = await db.query<{ notice_id: string }>(`SELECT s.notice_id FROM notice_state s JOIN notices n ON n.id = s.notice_id WHERE n.kind = 'feed' AND n.enabled = 1 AND n.stopped = 0 AND s.next_check_at <= ? ORDER BY s.next_check_at LIMIT ${Math.floor(limit)}`, [now]);
  return rows.map((r) => String(r.notice_id));
}

export type Check = { generation: string; /** 从什么时候开始算新的 */ since: number; etag: string | null; lastModified: string | null; /** 见过的摘要，新的在前；null 表示还没记过，这次只发 since 以后的 */ seen: string[] | null; failCount: number; failingSince: number | null };

/** 占住这次，同时排下一次。别人占了、还没到时间的返回 null */
export async function claimCheck(notice: Notice, nextAt: number, now = Date.now()): Promise<Check | null> {
  const { changes } = await db.execute('UPDATE notice_state SET next_check_at = ? WHERE notice_id = ? AND next_check_at <= ?', [nextAt, notice.id, now]);
  if (!changes) return null;
  const read = () => db.queryOne<Record<string, unknown>>('SELECT * FROM notice_state WHERE notice_id = ?', [notice.id]);
  let row = await read();
  // 换网站时断在了一半，以前见过的是别的网站的
  if (row && !String(row.generation).startsWith(`${configHash(notice)}:`)) {
    await resetState(notice);
    await db.execute('UPDATE notice_state SET next_check_at = ? WHERE notice_id = ?', [nextAt, notice.id]);
    row = await read();
  }
  if (!row) return null;
  const text = (x: unknown) => (x == null ? null : String(x));
  const generation = String(row.generation);
  return { generation, since: Number(generation.split(':')[2]) || now, etag: text(row.etag), lastModified: text(row.last_modified), seen: row.seen_json == null ? null : parse<string[]>(row.seen_json, []), failCount: Number(row.fail_count), failingSince: row.failing_since == null ? null : Number(row.failing_since) };
}

export const MAX_SEEN = 500;
/** 查好了：先把新的交给 enqueueNotice，再写这个，不然断了会丢。期间主人换了网站的返回 false */
export async function saveCheck(id: string, generation: string, { etag = null, lastModified = null, seen }: { etag?: string | null; lastModified?: string | null; seen: readonly string[] }, now = Date.now()): Promise<boolean> {
  const { changes } = await db.execute('UPDATE notice_state SET etag = ?, last_modified = ?, seen_json = ?, last_ok_at = ?, fail_count = 0, failing_since = NULL, problem = NULL WHERE notice_id = ? AND generation = ?', [etag, lastModified, JSON.stringify(seen.slice(0, MAX_SEEN)), now, id, generation]);
  return changes > 0;
}

/** 没有变化（304 或内容一样），只记看过了。不必每次都写 */
export const noteChecked = async (id: string, generation: string, now = Date.now()): Promise<void> => void (await db.execute('UPDATE notice_state SET last_ok_at = ?, fail_count = 0, failing_since = NULL, problem = NULL WHERE notice_id = ? AND generation = ?', [now, id, generation]));

/** 没读到。problem 写给主人看的原因，还不用说时传 null */
export const noteFailed = async (id: string, generation: string, problem: string | null, now = Date.now()): Promise<void> => void (await db.execute('UPDATE notice_state SET fail_count = fail_count + 1, failing_since = COALESCE(failing_since, ?), problem = ? WHERE notice_id = ? AND generation = ?', [now, problem?.slice(0, 200) ?? null, id, generation]));

/** 外面发来的收不了，写在列表上；收到好的就去掉 */
export const noteProblem = async (id: string, problem: string): Promise<void> => void (await db.execute('UPDATE notice_state SET problem = ? WHERE notice_id = ?', [problem.slice(0, 200), id]));
export const clearProblem = async (id: string): Promise<void> => void (await db.execute('UPDATE notice_state SET problem = NULL WHERE notice_id = ? AND problem IS NOT NULL', [id]));

/** 收到了一份对得上、读得懂的。solved：以前说的问题不在了。记录删掉以后，还看得出接通过 */
export const noteReceived = async (id: string, solved: boolean, now = Date.now()): Promise<void> => void (await db.execute(`UPDATE notice_state SET last_ok_at = ?${solved ? ', problem = NULL' : ''} WHERE notice_id = ?`, [now, id]));

export const isCurrent = async (id: string, generation: string): Promise<boolean> => (await db.queryOne<{ generation: string }>('SELECT generation FROM notice_state WHERE notice_id = ?', [id]))?.generation === generation;

export type NoticeState = { problem: string | null; lastOkAt: number | null; dropped: number; droppedAt: number | null };

const num = (x: unknown) => (x == null ? null : Number(x));
const rowToState = (r: Record<string, unknown>): NoticeState => ({ problem: r.problem == null ? null : String(r.problem), lastOkAt: num(r.last_ok_at), dropped: Number(r.dropped), droppedAt: num(r.dropped_at) });

export async function listStates(ownerId: string): Promise<Map<string, NoticeState>> {
  const rows = await db.query<Record<string, unknown>>('SELECT s.* FROM notice_state s JOIN notices n ON n.id = s.notice_id WHERE n.owner_id = ?', [ownerId]);
  return new Map(rows.map((r) => [String(r.notice_id), rowToState(r)]));
}

export async function noticeState(id: string): Promise<NoticeState | null> {
  const row = await db.queryOne<Record<string, unknown>>('SELECT * FROM notice_state WHERE notice_id = ?', [id]);
  return row ? rowToState(row) : null;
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
const MAX_FIELD = 500;
const MAX_PAYLOAD = 32 * 1024;
const sealOf = (noticeId: string) => `notice-event:${noticeId}`;

/** 一件事里的文字也有上限，不然一条就能占很多地方 */
const trimmed = (item: NoticeItem): NoticeItem => ({
  title: String(item.title ?? '').slice(0, MAX_FIELD),
  // 太长的网址截断了也打不开，不要
  ...(item.url && String(item.url).length <= MAX_FIELD ? { url: String(item.url) } : {}),
  ...(item.lines?.length ? { lines: item.lines.slice(0, 30).map((l) => ({ ...(l.label ? { label: String(l.label).slice(0, MAX_FIELD) } : {}), value: String(l.value).slice(0, MAX_FIELD), ...(l.personal ? { personal: true } : {}) })) } : {}),
});

/** 存一件事；已经存过的返回原来那行，isNew 是 false。没存进去时抛出，不能当成收下了 */
export async function saveEvent(noticeId: string, key: string, { items, more, raw }: Payload, held = false): Promise<{ id: string; isNew: boolean; outgoingId: string | null }> {
  const id = generateId();
  const kept: NoticeItem[] = [];
  let size = 0;
  for (const item of items.slice(0, MAX_ITEMS).map(trimmed)) {
    size += Buffer.byteLength(JSON.stringify(item));
    if (kept.length && size > MAX_PAYLOAD) break;
    kept.push(item);
  }
  // 网址可能很长，不同的编号不能截成一样的
  const unique = hash(key);
  const payload: Payload = { items: kept, more: (more ?? 0) + items.length - kept.length, ...(raw ? { raw: Buffer.from(raw).subarray(0, MAX_RAW).toString() } : {}) };
  await db.execute(`${insertIgnore()} INTO notice_events (id, notice_id, event_key, payload_enc, outgoing_id, created_at) VALUES (?, ?, ?, ?, ?, ?)`, [id, noticeId, unique, sealString(JSON.stringify(payload), sealOf(noticeId)), held ? '-' : null, Date.now()]);
  const row = await db.queryOne<{ id: string; outgoing_id: string | null }>('SELECT id, outgoing_id FROM notice_events WHERE notice_id = ? AND event_key = ?', [noticeId, unique]);
  if (!row) throw new Error('notice event was not saved');
  if (row.id === id) await trimEvents(noticeId).catch((e) => console.warn('[notices] trim failed', { noticeId }, String(e).slice(0, 120)));
  return { id: row.id, isNew: row.id === id, outgoingId: row.outgoing_id };
}

/** 这段时间里收过这个编号的。查的是还留着的 */
export const hasEvent = async (noticeId: string, key: string, since: number): Promise<boolean> =>
  Boolean(await db.queryOne('SELECT id FROM notice_events WHERE notice_id = ? AND event_key = ? AND created_at > ?', [noticeId, hash(key), since]));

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

/** 一个人的全部自动消息一共留这么多件 */
const KEEP_PER_OWNER = 300;

/** 每条只留最新的 50 件，一个人一共最多 300 件 */
async function trimEvents(noticeId: string): Promise<void> {
  const oldest = await db.queryOne<{ created_at: number }>(`SELECT created_at FROM notice_events WHERE notice_id = ? ORDER BY created_at DESC LIMIT 1 OFFSET ${KEEP_EVENTS}`, [noticeId]);
  if (oldest) await db.execute(`DELETE FROM notice_events WHERE notice_id = ? AND created_at <= ? AND ${WRITTEN}`, [noticeId, Number(oldest.created_at)]);
  const ownerId = (await getNotice(noticeId))?.ownerId;
  const mine = 'notice_id IN (SELECT id FROM notices WHERE owner_id = ?)';
  const old = await db.queryOne<{ created_at: number }>(`SELECT created_at FROM notice_events WHERE ${mine} ORDER BY created_at DESC LIMIT 1 OFFSET ${KEEP_PER_OWNER}`, [ownerId]);
  // 这里先查出编号：删除的语句里写到 notices 会清掉设置的缓存
  if (old) for (const { id } of await listNotices(ownerId!)) await db.execute(`DELETE FROM notice_events WHERE notice_id = ? AND created_at <= ? AND ${WRITTEN}`, [id, Number(old.created_at)]);
}

/** 收到的内容最多留 7 天 */
export async function purgeNoticeEvents(now = Date.now()): Promise<void> {
  await db.execute('DELETE FROM notice_events WHERE created_at < ?', [now - 7 * DAY_MS]);
}

// ---------- 管理员 ----------

export type AdminNotice = Pick<Notice, 'id' | 'name' | 'kind' | 'enabled' | 'stopped' | 'ownerId' | 'createdAt'> & { owner: string; botName: string };

/** 最近建的，可以按用户或名字找。不含内容、收件人和地址 */
export async function listForAdmin(find = '', limit = 200): Promise<AdminNotice[]> {
  const rows = await db.query<Record<string, unknown>>(
    `SELECT n.id, n.name, n.kind, n.enabled, n.stopped, n.owner_id, n.created_at, u.email, u.name AS user_name, b.name AS bot_name
     FROM notices n JOIN users u ON u.id = n.owner_id JOIN bots b ON b.id = n.bot_id ${find ? 'WHERE n.name LIKE ? OR u.email LIKE ? OR u.name LIKE ?' : ''} ORDER BY n.created_at DESC LIMIT ${Math.floor(limit)}`,
    find ? Array(3).fill(`%${find}%`) : [],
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
  const notice = stopped ? null : await getNotice(id);
  // 停着的时候网站上发的不补
  if (notice?.stopped && notice.kind === 'feed') await resetState(notice, Date.now());
  const { changes } = await db.execute('UPDATE notices SET stopped = ? WHERE id = ?', [stopped ? 1 : 0, id]);
  if (changes && stopped) await cancelPending(id, 'stopped');
  return changes > 0;
}
