import { createHash } from 'node:crypto';
import { db, getKvRedis, isRelationalDatabaseConfigured } from '@/lib/data-layer';
import { getSqlDialect } from '@/lib/database/sql-dialect';
import { announce } from '@/lib/chat/live';
import { inBackground } from '@/lib/shared/in-background';
import { getPlatformSettings } from '@/lib/platform-settings';
import type { Message } from '@/types';

export type PeerType = 'group' | 'contact';

export interface ChatMessage {
  id: string;
  role: 'user' | 'bot' | 'system';
  text: string;
  timestamp: number;
  peerId?: string;
  peerType?: PeerType;
  /** 群里是谁说的 */
  from?: string;
  /** 说话的人的编号，只有群里的才有 */
  uid?: string;
  /** 在表单里填的，群里的人看不到，总结时要跳过 */
  inForm?: boolean;
  /** 群发出去的，不算在和对方的一问一答里 */
  broadcast?: boolean;
  /** 主人的回复没能马上发出：等对方下次说话时带上、已经带上、一直没有机会带上 */
  delivery?: 'waiting' | 'sent' | 'lost';
  /** 带图片和按钮的原样内容。只有网页聊天存，访客的窗口照着显示 */
  content?: Message;
}

export interface ContactRecord {
  id: string;
  /** 平台没给名字时和 id 一样，不会盖掉以前存下的名字 */
  name: string;
  role?: string;
  avatar?: string;
}

export interface GroupRecord {
  id: string;
  name: string;
}

export interface ChatStore {
  appendMessage(params: {
    platform: string;
    botId: string;
    peerType?: PeerType | null;
    peerId?: string | null;
    message: ChatMessage;
    cap: number;
  }): Promise<void>;
  listMessages(params: {
    platform: string;
    botId: string;
    peerType?: PeerType | null;
    peerId?: string | null;
    limit?: number;
    offset?: number;
  }): Promise<ChatMessage[]>;
  upsertContact(params: { platform: string; botId: string; contact: ContactRecord; groupId?: string }): Promise<void>;
  listContacts(params: { platform: string; botId: string; groupId?: string }): Promise<ContactRecord[]>;
  deleteContact(params: { platform: string; botId: string; id: string; groupId?: string }): Promise<void>;
  upsertGroup(params: { platform: string; botId: string; group: GroupRecord }): Promise<void>;
  listGroups(params: { platform: string; botId: string }): Promise<GroupRecord[]>;
  deleteGroup(params: { platform: string; botId: string; id: string }): Promise<void>;
}

function kvMessageKey(platform: string, botId: string, peerType?: PeerType | null, peerId?: string | null) {
  if (peerId && peerType) return `chat:messages:${platform}:${botId}:${peerType}:${peerId}`;
  return `chat:messages:${platform}:${botId}`;
}

/** 一个会话在缓存里的键 */
export const chatCacheKey = (platform: string, botId: string, peerType: PeerType, peerId: string) =>
  kvMessageKey(platform, botId, peerType, peerId);

function kvContactsKey(platform: string, botId: string, groupId?: string) {
  return groupId
    ? `chat:contacts:${platform}:${botId}:group:${groupId}`
    : `chat:contacts:${platform}:${botId}`;
}

function kvGroupsKey(platform: string, botId: string) {
  return `chat:groups:${platform}:${botId}`;
}

class KvChatStore implements ChatStore {
  private kv() {
    return getKvRedis();
  }

  async appendMessage({ platform, botId, peerType, peerId, message, cap }: Parameters<ChatStore['appendMessage']>[0]) {
    const key = kvMessageKey(platform, botId, peerType ?? undefined, peerId ?? undefined);
    const kv = this.kv();
    // 同时发出的命令合在一次请求里，先后不变
    await Promise.all([kv.rpush(key, message), kv.ltrim(key, -cap, -1)]);
  }

  /**
   * 与 SqlChatStore 一致：返回 **最新在前**（ORDER BY created_at DESC 语义）。
   * 列表经 rpush 写入，最右为最新，故用 LRANGE 负下标取尾部再 reverse。
   */
  async listMessages({ platform, botId, peerType, peerId, limit = 200, offset = 0 }: Parameters<ChatStore['listMessages']>[0]) {
    const key = kvMessageKey(platform, botId, peerType ?? undefined, peerId ?? undefined);
    const lim = limit ?? 200;
    const off = offset ?? 0;
    const sliceLen = off + lim;
    const start = -sliceLen;
    const end = off === 0 ? -1 : -(off + 1);
    const messages = (await this.kv().lrange<ChatMessage>(key, start, end)) || [];
    return [...messages].reverse();
  }

  async upsertContact({ platform, botId, contact, groupId }: Parameters<ChatStore['upsertContact']>[0]) {
    const key = kvContactsKey(platform, botId, groupId);
    const kv = this.kv();
    const list = (await kv.get<ContactRecord[]>(key)) || [];
    const before = list.find((c) => c.id === contact.id);
    const known = before && contact.name === contact.id ? { ...contact, name: before.name } : contact;
    const next = list.filter((c) => c.id !== contact.id).concat({ ...known, avatar: contact.avatar ?? before?.avatar });
    await kv.set(key, next, { ex: 60 * 30 });
  }

  async listContacts({ platform, botId, groupId }: Parameters<ChatStore['listContacts']>[0]) {
    const key = kvContactsKey(platform, botId, groupId);
    return (await this.kv().get<ContactRecord[]>(key)) || [];
  }

  async upsertGroup({ platform, botId, group }: Parameters<ChatStore['upsertGroup']>[0]) {
    const key = kvGroupsKey(platform, botId);
    const kv = this.kv();
    const list = (await kv.get<GroupRecord[]>(key)) || [];
    const next = list.filter((g) => g.id !== group.id).concat(group);
    await kv.set(key, next, { ex: 60 * 30 });
  }

  async listGroups({ platform, botId }: Parameters<ChatStore['listGroups']>[0]) {
    const key = kvGroupsKey(platform, botId);
    return (await this.kv().get<GroupRecord[]>(key)) || [];
  }

  async deleteContact({ platform, botId, id, groupId }: Parameters<ChatStore['deleteContact']>[0]) {
    const key = kvContactsKey(platform, botId, groupId);
    const kv = this.kv();
    const list = (await kv.get<ContactRecord[]>(key)) || [];
    const next = list.filter((c) => c.id !== id);
    await kv.set(key, next, { ex: 60 * 30 });
  }

  async deleteGroup({ platform, botId, id }: Parameters<ChatStore['deleteGroup']>[0]) {
    const key = kvGroupsKey(platform, botId);
    const kv = this.kv();
    const list = (await kv.get<GroupRecord[]>(key)) || [];
    const next = list.filter((g) => g.id !== id);
    await kv.set(key, next, { ex: 60 * 30 });
  }
}

/**
 * messages.id 是全表唯一的，而平台的消息编号只在一个会话内唯一（如 Telegram 每个聊天都从 1 开始），
 * 所以存库时加上会话前缀，读出时去掉。
 */
function rowIdPrefix(platform: string, botId: string, peerType: string, peerId: string): string {
  const hash = createHash('sha256').update(JSON.stringify([platform, botId, peerType, peerId])).digest('hex');
  return `${hash.slice(0, 16)}:`;
}

/** 存进聊天记录的消息编号。MySQL 的 id 列是 VARCHAR(128)，过长的编号改存摘要 */
export function storedMessageId(id: string): string {
  return id.length > 100 ? createHash('sha256').update(id).digest('hex') : id;
}

/** 去掉会话前缀（16 位摘要和冒号） */
export const plainMessageId = (rowId: string) => rowId.slice(17);

/** 这条消息在 messages 表里的编号 */
export const messageRowId = (platform: string, botId: string, peerType: PeerType, peerId: string, id: string) =>
  rowIdPrefix(platform, botId, peerType, peerId) + storedMessageId(id);

/** 存下的回复最多等这么久，再晚带上对方已经看不懂了 */
export const KEEP_REPLY_MS = 7 * 24 * 60 * 60 * 1000;

/** raw_data 里记的送达状态 */
export const deliveryData = (delivery: 'waiting' | 'sent') => JSON.stringify({ delivery });

function deliveryOf(raw: unknown, sentAt: number): ChatMessage['delivery'] {
  if (raw === deliveryData('sent')) return 'sent';
  if (raw !== deliveryData('waiting')) return undefined;
  return sentAt < Date.now() - KEEP_REPLY_MS ? 'lost' : 'waiting';
}

/** from 一定写在最前面，senderOf 靠它识别 */
const rawOf = ({ from, uid, inForm, content }: ChatMessage) => (from || uid ? JSON.stringify({ from: from ?? '', uid, inForm }) : content ? JSON.stringify({ content }) : null);

export function contentOf(raw: unknown): Message | undefined {
  if (typeof raw !== 'string' || !raw.startsWith('{"content":')) return undefined;
  return (JSON.parse(raw) as { content: Message }).content;
}

/** raw_data 里记的群成员名字；以前存的其他内容不管 */
export function senderOf(raw: unknown): { from?: string; uid?: string; inForm?: boolean } {
  if (typeof raw !== 'string' || !raw.startsWith('{"from":')) return {};
  const { from, uid, inForm } = JSON.parse(raw) as { from: string; uid?: string; inForm?: boolean };
  return { from: from || undefined, uid, ...(inForm ? { inForm } : {}) };
}

/** 群消息多，不必每条都裁剪一次；多留的这几条很快会删掉 */
const TRIM_EVERY = 50;
const sinceTrim = new Map<string, number>();
function isTimeToTrim(peerType: string, chat: string): boolean {
  if (peerType !== 'group') return true;
  const n = (sinceTrim.get(chat) ?? TRIM_EVERY - 1) + 1;
  if (!sinceTrim.has(chat) && sinceTrim.size >= 5_000) sinceTrim.clear();
  sinceTrim.set(chat, n % TRIM_EVERY);
  return n >= TRIM_EVERY;
}

/** 群发的消息在 messages 表里用这个 role，会话列表据此跳过 */
export const BROADCAST_ROLE = 'broadcast';

/** 关系库（libSQL / node:sqlite / MySQL）上的聊天持久化，经统一 DbClient */
class SqlChatStore implements ChatStore {
  /** 消息已经存好了，不等旧的删完；没删掉也不算失败，下次再删 */
  private trim(sql: string, params: (string | number)[]): void {
    inBackground(db.execute(sql, params).catch((e) => console.warn('[Chat] trim failed', e)));
  }

  async appendMessage({ platform, botId, peerType, peerId, message, cap }: Parameters<ChatStore['appendMessage']>[0]) {
    const pt = peerType ?? 'contact';
    const pid = peerId ?? '';
    const id = rowIdPrefix(platform, botId, pt, pid) + storedMessageId(message.id);
    const now = new Date().toISOString();
    const trims = isTimeToTrim(pt, rowIdPrefix(platform, botId, pt, pid));
    if (getSqlDialect() === 'mysql') {
      await db.execute(
        `INSERT IGNORE INTO messages (id, platform, bot_id, peer_id, peer_type, role, content, raw_data, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, platform, botId, pid, pt, message.broadcast ? BROADCAST_ROLE : message.role, message.text, rawOf(message), now]
      );
      if (trims) this.trim(
        `DELETE FROM messages WHERE id IN (
           SELECT id FROM (
             SELECT id FROM messages
             WHERE platform = ? AND bot_id = ? AND peer_type = ? AND peer_id = ?
             ORDER BY created_at DESC
             LIMIT 4294967295 OFFSET ?
           ) _trim
         )`,
        [platform, botId, pt, pid, cap]
      );
    } else {
      await db.execute(
        `INSERT INTO messages (id, platform, bot_id, peer_id, peer_type, role, content, raw_data, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO NOTHING`,
        [id, platform, botId, pid, pt, message.broadcast ? BROADCAST_ROLE : message.role, message.text, rawOf(message), now]
      );
      if (trims) this.trim(
        `DELETE FROM messages
         WHERE rowid IN (
           SELECT rowid FROM messages
           WHERE platform = ? AND bot_id = ? AND peer_type = ? AND peer_id = ?
           ORDER BY created_at DESC
           LIMIT -1 OFFSET ?
         )`,
        [platform, botId, pt, pid, cap]
      );
    }
    // 群发一次涉及几千个会话，不一个个通知
    if (!message.broadcast) announce(botId, { peerType: pt, peerId: pid });
  }

  async listMessages({ platform, botId, peerType, peerId, limit = 200, offset = 0 }: Parameters<ChatStore['listMessages']>[0]) {
    const pt = peerType ?? 'contact';
    const pid = peerId ?? '';
    const prefix = rowIdPrefix(platform, botId, pt, pid);
    const rows = await db.query<any>(
      `SELECT id, role, content as text, raw_data as raw, created_at as timestamp, peer_id as peerId, peer_type as peerType
       FROM messages
       WHERE platform = ? AND bot_id = ? AND peer_type = ? AND peer_id = ?
       ORDER BY created_at DESC
       LIMIT ? OFFSET ?`,
      [platform, botId, pt, pid, limit, offset]
    );
    return rows.map((r: any) => ({
      id: String(r.id).startsWith(prefix) ? String(r.id).slice(prefix.length) : String(r.id),
      ...(r.role === BROADCAST_ROLE ? { role: 'bot', broadcast: true } : { role: r.role }),
      text: r.text,
      timestamp: new Date(r.timestamp).getTime(),
      peerId: r.peerId || undefined,
      peerType: r.peerType || undefined,
      ...senderOf(r.raw),
      content: contentOf(r.raw),
      delivery: deliveryOf(r.raw, new Date(r.timestamp).getTime()),
    })) as ChatMessage[];
  }

  async upsertContact({ platform, botId, contact }: Parameters<ChatStore['upsertContact']>[0]) {
    const now = new Date().toISOString();
    if (getSqlDialect() === 'mysql') {
      await db.execute(
        `INSERT INTO contacts (peer_id, platform, bot_id, name, avatar, role, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE name = IF(VALUES(name) = peer_id, COALESCE(name, peer_id), VALUES(name)),
           avatar = COALESCE(VALUES(avatar), avatar), role = VALUES(role), updated_at = VALUES(updated_at)`,
        [contact.id, platform, botId, contact.name, contact.avatar ?? null, contact.role || null, now]
      );
    } else {
      await db.execute(
        `INSERT INTO contacts (peer_id, platform, bot_id, name, avatar, role, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(peer_id, platform, bot_id)
         DO UPDATE SET name = CASE WHEN excluded.name = contacts.peer_id THEN COALESCE(contacts.name, contacts.peer_id) ELSE excluded.name END,
           avatar = COALESCE(excluded.avatar, contacts.avatar), role = excluded.role, updated_at = excluded.updated_at`,
        [contact.id, platform, botId, contact.name, contact.avatar ?? null, contact.role || null, now]
      );
    }
  }

  async listContacts({ platform, botId }: Parameters<ChatStore['listContacts']>[0]) {
    const rows = await db.query<any>(
      `SELECT peer_id as id, name, role FROM contacts
       WHERE platform = ? AND bot_id = ?
       ORDER BY updated_at DESC`,
      [platform, botId]
    );
    return rows.map((r: any) => ({ id: r.id, name: r.name, role: r.role })) as ContactRecord[];
  }

  async deleteContact({ platform, botId, id }: Parameters<ChatStore['deleteContact']>[0]) {
    await db.execute(`DELETE FROM contacts WHERE peer_id = ? AND platform = ? AND bot_id = ?`, [
      id,
      platform,
      botId,
    ]);
  }

  async upsertGroup({ platform, botId, group }: Parameters<ChatStore['upsertGroup']>[0]) {
    const now = new Date().toISOString();
    if (getSqlDialect() === 'mysql') {
      await db.execute(
        `INSERT INTO \`groups\` (group_id, platform, bot_id, name, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE name = IF(VALUES(name) = group_id, name, VALUES(name)), updated_at = VALUES(updated_at)`,
        [group.id, platform, botId, group.name, now]
      );
    } else {
      await db.execute(
        `INSERT INTO groups (group_id, platform, bot_id, name, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(group_id, platform, bot_id)
         DO UPDATE SET name = CASE WHEN excluded.name = groups.group_id THEN groups.name ELSE excluded.name END, updated_at = excluded.updated_at`,
        [group.id, platform, botId, group.name, now]
      );
    }
  }

  async listGroups({ platform, botId }: Parameters<ChatStore['listGroups']>[0]) {
    const rows = await db.query<any>(
      `SELECT group_id as id, name FROM \`groups\`
       WHERE platform = ? AND bot_id = ?
       ORDER BY updated_at DESC`,
      [platform, botId]
    );
    return rows.map((r: any) => ({ id: r.id, name: r.name })) as GroupRecord[];
  }

  async deleteGroup({ platform, botId, id }: Parameters<ChatStore['deleteGroup']>[0]) {
    await db.execute(`DELETE FROM \`groups\` WHERE group_id = ? AND platform = ? AND bot_id = ?`, [
      id,
      platform,
      botId,
    ]);
  }
}

function logHybridChatSqlFailure(op: string, err: unknown, meta: Record<string, unknown>) {
  const message = err instanceof Error ? err.message : String(err);
  console.warn(
    JSON.stringify({
      event: 'hybrid_chat_sql_failure',
      op,
      error: message,
      ...meta,
    }),
  );
}

class HybridChatStore implements ChatStore {
  private kvStore = new KvChatStore();
  private sqlStore: SqlChatStore | null = null;

  private async sqlRequired(): Promise<boolean> {
    return (await getPlatformSettings()).chatSqlRequired;
  }

  private async ensureSql(platform: string) {
    // 沙盒机器人不在 bots 表里，写库会违反外键
    if (platform === 'sandbox') return null;
    if (this.sqlStore) return this.sqlStore;
    if (!isRelationalDatabaseConfigured()) return null;
    this.sqlStore = new SqlChatStore();
    return this.sqlStore;
  }

  /** 数据库和缓存各存一份。不要求必须进数据库时两边同时写，少等一次 */
  private async saveBoth(op: string, { platform, botId }: { platform: string; botId: string }, save: (store: ChatStore) => Promise<void>, together = true): Promise<void> {
    const sqlRequired = await this.sqlRequired();
    const sql = await this.ensureSql(platform);
    if (!sql) return save(this.kvStore);
    const toSql = save(sql).then(
      () => true,
      (e) => {
        logHybridChatSqlFailure(op, e, { platform, botId });
        if (sqlRequired) throw e;
        return false;
      },
    );
    if (together && !sqlRequired) await Promise.all([toSql, save(this.kvStore)]);
    else if (!(await toSql) || together) await save(this.kvStore);
  }

  async appendMessage(args: Parameters<ChatStore['appendMessage']>[0]) {
    // 群发一次要写几千个会话，已经进了数据库的不再占内存
    await this.saveBoth('appendMessage', args, (store) => store.appendMessage(args), !args.message.broadcast);
  }

  async listMessages(args: Parameters<ChatStore['listMessages']>[0]) {
    const sql = await this.ensureSql(args.platform);
    if (sql) {
      try {
        return await sql.listMessages(args);
      } catch (e) {
        logHybridChatSqlFailure('listMessages', e, { platform: args.platform, botId: args.botId });
      }
    }
    return this.kvStore.listMessages(args);
  }

  async upsertContact(args: Parameters<ChatStore['upsertContact']>[0]) {
    // 缓存里一个群的人存成一整份，群里每句话都写一遍太费；数据库没写成时才写
    await this.saveBoth('upsertContact', args, (store) => store.upsertContact(args), !args.groupId);
  }

  async listContacts(args: Parameters<ChatStore['listContacts']>[0]) {
    const sql = await this.ensureSql(args.platform);
    if (sql) {
      try {
        return await sql.listContacts(args);
      } catch (e) {
        logHybridChatSqlFailure('listContacts', e, { platform: args.platform, botId: args.botId });
      }
    }
    return this.kvStore.listContacts(args);
  }

  async upsertGroup(args: Parameters<ChatStore['upsertGroup']>[0]) {
    await this.saveBoth('upsertGroup', args, (store) => store.upsertGroup(args));
  }

  async listGroups(args: Parameters<ChatStore['listGroups']>[0]) {
    const sql = await this.ensureSql(args.platform);
    if (sql) {
      try {
        return await sql.listGroups(args);
      } catch (e) {
        logHybridChatSqlFailure('listGroups', e, { platform: args.platform, botId: args.botId });
      }
    }
    return this.kvStore.listGroups(args);
  }

  async deleteContact(args: Parameters<ChatStore['deleteContact']>[0]) {
    const sqlReq = await this.sqlRequired();
    const sql = await this.ensureSql(args.platform);
    let sqlWriteOk = !sql;
    if (sql) {
      try {
        await sql.deleteContact(args);
        sqlWriteOk = true;
      } catch (e) {
        logHybridChatSqlFailure('deleteContact', e, { platform: args.platform, botId: args.botId });
        if (sqlReq) throw e;
      }
    }
    if (!sqlReq || sqlWriteOk) {
      await this.kvStore.deleteContact(args);
    }
  }

  async deleteGroup(args: Parameters<ChatStore['deleteGroup']>[0]) {
    const sqlReq = await this.sqlRequired();
    const sql = await this.ensureSql(args.platform);
    let sqlWriteOk = !sql;
    if (sql) {
      try {
        await sql.deleteGroup(args);
        sqlWriteOk = true;
      } catch (e) {
        logHybridChatSqlFailure('deleteGroup', e, { platform: args.platform, botId: args.botId });
        if (sqlReq) throw e;
      }
    }
    if (!sqlReq || sqlWriteOk) {
      await this.kvStore.deleteGroup(args);
    }
  }
}

/** 只从数据库读，读不到就报错。导出时不能悄悄用缓存里不完整的内容 */
export const listSavedMessages: ChatStore['listMessages'] = (params) => new SqlChatStore().listMessages(params);

/** 只写数据库，写不进去就报错。网页聊天的回复写进去才算发出 */
export const saveMessage: ChatStore['appendMessage'] = (params) => new SqlChatStore().appendMessage(params);

let _store: ChatStore | null = null;
export function getChatStore(): ChatStore {
  if (_store) return _store;
  _store = new HybridChatStore();
  return _store;
}

/** 和机器人私聊过的人 */
export async function privatePeers(botId: string): Promise<Set<string>> {
  const rows = await db.query<{ peer_id: string }>("SELECT DISTINCT peer_id FROM messages WHERE bot_id = ? AND peer_type = 'contact'", [botId]);
  return new Set(rows.map((r) => r.peer_id));
}

/** “试一试”里的聊天记录 */
export function sandboxChatCacheKey(botId: string, userId: string): string {
  return kvMessageKey('sandbox', botId, 'contact', userId);
}

/** 机器人在 KV 里的聊天记录和联系人的键。要在删除机器人之前取，因为会话清单在数据库里，会随机器人一起删除 */
export async function botChatCacheKeys(platform: string, botId: string, ownerId?: string | null): Promise<string[]> {
  const [peers, groups] = await Promise.all([
    db.query<{ peer_type: PeerType; peer_id: string }>(
      'SELECT DISTINCT peer_type, peer_id FROM messages WHERE bot_id = ?',
      [botId],
    ),
    db.query<{ group_id: string }>('SELECT group_id FROM `groups` WHERE bot_id = ?', [botId]),
  ]);
  return [
    ...peers.map((p) => kvMessageKey(platform, botId, p.peer_type, p.peer_id)),
    ...groups.map((g) => kvContactsKey(platform, botId, g.group_id)),
    kvContactsKey(platform, botId),
    kvGroupsKey(platform, botId),
    // “试一试”里用这个机器人发过的消息
    ...(ownerId ? [sandboxChatCacheKey(botId, ownerId)] : []),
  ];
}
