import { openString, sealString } from '@/lib/crypto/secret-box';
import { db } from '@/lib/data-layer';
import { getSqlDialect } from '@/lib/database/sql-dialect';
import { storedMessageId } from '@/lib/persistence/chat-store';
import { generateId } from '@/lib/shared/utils';
import type { ActionResult } from '@/types';
import { setTrusted, takeBackStrike } from './members';

/** 处理违规的记录 */

const MAX_EXCERPT = 300;
const sealedFor = (botId: string) => `community_actions:${botId}`;
/** 办成了记 ok，没成记原因；interrupted 是处理到一半程序停了 */
const resultOf = (r: ActionResult) => (r.ok ? 'ok' : r.reason);

export type GroupAction = {
  id: string;
  communityId: string;
  userId: string;
  /** 存进记录的编号，太长的是摘要，不一定能拿去调平台的接口 */
  messageId: string;
  rule: string;
  trial: boolean;
  deleteResult: string | null;
  /** removed 是后来被主人移出群了 */
  muteResult: string | null;
  excerpt: string | null;
  counted: boolean;
  at: number;
  undoneAt: number | null;
};

/**
 * 处罚之前先占住这条消息。已经有人占了（平台重复推送、先发后改又命中）返回 null，不能再处罚一次。
 */
export async function claimAction(x: { botId: string; communityId: string; userId: string; messageId: string; rule: string; trial: boolean; excerpt: string }): Promise<string | null> {
  const id = generateId();
  const excerpt = Array.from(x.excerpt).slice(0, MAX_EXCERPT).join('');
  const { changes } = await db.execute(
    `${getSqlDialect() === 'mysql' ? 'INSERT IGNORE' : 'INSERT OR IGNORE'} INTO community_actions (id, bot_id, community_id, user_id, message_id, rule, trial, excerpt, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, x.botId, x.communityId, x.userId, storedMessageId(x.messageId), x.rule, x.trial ? 1 : 0, excerpt ? sealString(excerpt, sealedFor(x.botId)) : null, Date.now()],
  );
  return changes > 0 ? id : null;
}

/** 记下办得怎么样。counted：这条有没有给他加次数 */
export const finishAction = (id: string, { deleted, muted, counted }: { deleted: ActionResult; muted?: ActionResult; counted: boolean }) =>
  db.execute('UPDATE community_actions SET delete_result = ?, mute_result = ?, counted = ? WHERE id = ?', [resultOf(deleted), muted ? resultOf(muted) : null, counted ? 1 : 0, id]);

function toAction(botId: string, r: Record<string, unknown>): GroupAction {
  const text = (x: unknown) => (x == null ? null : String(x));
  let excerpt = text(r.excerpt);
  try {
    excerpt = excerpt && openString(excerpt, sealedFor(botId));
  } catch {
    excerpt = null;
  }
  return {
    id: String(r.id),
    communityId: String(r.community_id),
    userId: String(r.user_id),
    messageId: String(r.message_id),
    rule: String(r.rule),
    trial: Number(r.trial) > 0,
    deleteResult: text(r.delete_result),
    muteResult: text(r.mute_result),
    excerpt,
    counted: Number(r.counted) > 0,
    at: Number(r.at),
    undoneAt: r.undone_at == null ? null : Number(r.undone_at),
  };
}

/** 新的在前。before 是上一页最后一条；同一毫秒可能有好几条，所以也比编号 */
export async function listActions(botId: string, { communityId, before, limit = 50 }: { communityId?: string; before?: Pick<GroupAction, 'at' | 'id'>; limit?: number } = {}): Promise<GroupAction[]> {
  const rows = await db.query(
    `SELECT * FROM community_actions WHERE bot_id = ?${before ? ' AND (at < ? OR (at = ? AND id < ?))' : ''}${communityId === undefined ? '' : ' AND community_id = ?'} ORDER BY at DESC, id DESC LIMIT ?`,
    [botId, ...(before ? [before.at, before.at, before.id] : []), ...(communityId === undefined ? [] : [communityId]), limit],
  );
  return rows.map((r) => toAction(botId, r));
}

export async function getAction(botId: string, id: string): Promise<GroupAction | null> {
  const row = await db.queryOne('SELECT * FROM community_actions WHERE bot_id = ? AND id = ?', [botId, id]);
  return row && toAction(botId, row);
}

/** 主人把他移出群了：这个群里他的记录都标上，不再显示“移出”。以后再进来违规的是新的记录 */
export const noteRemoved = (botId: string, { communityId, userId }: Pick<GroupAction, 'communityId' | 'userId'>) =>
  db.execute("UPDATE community_actions SET mute_result = 'removed' WHERE bot_id = ? AND community_id = ? AND user_id = ? AND undone_at IS NULL", [botId, communityId, userId]);

/** “弄错了”：只改记录和次数，解除禁言要另外调平台。点两次只扣一次 */
export async function undoAction(botId: string, action: GroupAction, trust: boolean): Promise<void> {
  const who = { botId, communityId: action.communityId, userId: action.userId };
  const { changes } = await db.execute('UPDATE community_actions SET undone_at = ? WHERE bot_id = ? AND id = ? AND undone_at IS NULL', [Date.now(), botId, action.id]);
  if (changes > 0 && action.counted) await takeBackStrike(who);
  if (trust) await setTrusted(who, true);
}
