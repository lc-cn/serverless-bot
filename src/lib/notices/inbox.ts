import { db } from '@/lib/data-layer';
import { isMissingTable } from '@/lib/groups/missing-tables';
import { storage } from '@/lib/persistence';
import { assertConnected, usableBot } from './deliver';
import { fillNotice } from './fill';
import { closeOutgoing, getOutgoing, openOutgoing } from './outbox';
import type { NoticeItem } from './settings';
import { isStopped } from './stops';
import { getNotice, isCurrent, saveEvent, type Notice } from './store';

/**
 * 收到的事先存下来，再合并成消息：第一件马上发，随后一分钟内来的攒成一条。
 * 数据库没有事务：每一步断了，collectNotices 每分钟都会接着做。
 */

const GATHER_MS = 60_000;
/** 排着这么久还没发出去就不发了 */
const LIFE_MS = 6 * 60 * 60_000;
/** 收到后这么久还没排上的，是处理到一半断了 */
const ORPHAN_MS = 15_000;

/** 现在为什么不能发；能发时返回 null。停着的不收、不查，也不算出错 */
export async function whyInactive(notice: Notice): Promise<'off' | 'stopped' | 'botOff' | 'owner' | null> {
  if (!notice.enabled) return 'off';
  if (await isStopped(notice.ownerId, notice)) return 'stopped';
  const config = await storage.getBot(notice.botId);
  // 只有主人能建；机器人归别人以后不再发
  if (config && config.ownerId !== notice.ownerId) return 'owner';
  const bot = await usableBot(config, notice.ownerId);
  assertConnected();
  return typeof bot === 'string' ? (bot === 'owner' ? 'owner' : 'botOff') : null;
}

/** 有设好的字才发 */
export function isWanted(words: readonly string[], item: NoticeItem): boolean {
  if (!words.length) return true;
  const said = [item.title, ...(item.lines ?? []).filter((l) => !l.blank).flatMap((l) => [l.label ?? '', l.value])].join('\n').normalize('NFKC').toLowerCase();
  return words.some((w) => said.includes(w.normalize('NFKC').toLowerCase()));
}

/** queued 排上了；duplicate 收过了；skipped 停着；filtered 没有设好的字 */
export type Received = 'queued' | 'duplicate' | 'skipped' | 'filtered' | 'held';

type Extra = {
  /** 没放进 items 的还有几条 */
  more?: number;
  raw?: string;
  /** 只收下来给主人看，不发，例如认字段用的第一份表单、GitHub 的接通测试。返回 held */
  hold?: boolean;
  /** 查网站时 claimCheck 给的。这期间主人换了网站的，不发 */
  generation?: string;
  /** 存好以后的事放到响应之后做。金数据两秒没等到回应就当没收到 */
  later?: (work: () => Promise<void>) => void;
  /** 已经用 isWanted 挑过，more 里的也都合适 */
  picked?: boolean;
};

/**
 * 有新鲜事时调用。eventKey 是这件事自己的编号，同一个编号只发一次。
 * 没存下来时抛出，不能当成收下了；存下来以后断了会自己接着做。调用的人在响应之后运行 deliverOutgoing 马上发。
 */
export async function enqueueNotice(noticeId: string, eventKey: string, items: readonly NoticeItem[], { more, raw, hold, generation, later, picked }: Extra = {}): Promise<Received> {
  const notice = await getNotice(noticeId);
  assertConnected();
  if (!notice || (await whyInactive(notice))) return 'skipped';
  if (generation && !(await isCurrent(noticeId, generation))) return 'skipped';
  if (hold) return (await saveEvent(noticeId, eventKey, { items: [...items], more, raw }, true)).isNew ? 'held' : 'duplicate';
  const fits = picked ? [...items] : items.filter((x) => isWanted(notice.words, x));
  if (!fits.length) return 'filtered';
  // 设了要有哪些字时，没列出来的不知道有没有，不说还有几条
  const event = await saveEvent(noticeId, eventKey, { items: fits, more: notice.words.length && !picked ? 0 : more, raw });
  if (!event.isNew) return 'duplicate';
  const receivedAt = Date.now();
  const join = () => attach(notice, event.id, receivedAt).catch((e) => console.error('[notices] attach failed', { noticeId }, String(e).slice(0, 300)));
  if (later) later(join);
  else await join();
  return 'queued';
}

type Window = { n: number; part: number; createdAt: number; sendAfter: number };

/** 最近一次是什么时候开始的。编号是 w次数:先后 */
async function lastWindow(noticeId: string): Promise<Window | null> {
  const rows = await db.query<Record<string, unknown>>("SELECT dedupe_key, created_at, send_after FROM outgoing WHERE source_kind = 'notice' AND source_id = ? AND dedupe_key LIKE 'w%' ORDER BY created_at DESC LIMIT 10", [noticeId]);
  const all = rows.map((r) => {
    const [n, part] = String(r.dedupe_key).slice(1).split(':').map(Number);
    return { n, part, createdAt: Number(r.created_at), sendAfter: Number(r.send_after) };
  });
  return all.sort((a, b) => b.n - a.n || b.part - a.part)[0] ?? null;
}

/** 放进一条还在收内容的消息里。几个请求同时来，只有一个开得成新的，其余的进后一条 */
async function attach(notice: Notice, eventId: string, receivedAt: number): Promise<void> {
  for (let i = 0; i < 6; i++) {
    const now = Date.now();
    const last = await lastWindow(notice.id);
    const until = last ? (last.part ? last.sendAfter : last.createdAt + GATHER_MS) : 0;
    const gathering = now < until;
    const key = gathering ? `w${last!.n}:1` : `w${(last?.n ?? 0) + 1}:0`;
    const { row, isNew } = await openOutgoing({ botId: notice.botId, source: { kind: 'notice', id: notice.id }, key, sendAfter: gathering ? until : now, expiresAt: receivedAt + LIFE_MS });
    // 别人刚开了这一条，它马上就发，我进后一条
    if (!gathering && !isNew) continue;
    await db.execute("UPDATE notice_events SET outgoing_id = ? WHERE id = ? AND outgoing_id IS NULL AND EXISTS (SELECT 1 FROM outgoing o WHERE o.id = ? AND o.status = 'open')", [row.id, eventId, row.id]);
    if (!gathering) await close(row.id);
    const event = await db.queryOne<{ outgoing_id: string | null }>('SELECT outgoing_id FROM notice_events WHERE id = ?', [eventId]);
    if (!event || event.outgoing_id) return;
  }
  // 一直没排上，下一分钟再来
}

async function close(outgoingId: string): Promise<void> {
  await closeOutgoing(outgoingId);
  const row = await getOutgoing(outgoingId);
  if (row) await fillNotice(row);
}

/** 每分钟：攒够时间的合成一条，处理到一半断了的接着做。之后要运行 deliverOutgoing。做不完的下一分钟接着做 */
export async function collectNotices(now = Date.now(), budgetMs = 40_000): Promise<void> {
  const deadline = Date.now() + budgetMs;
  try {
    const orphans = await db.query<{ id: string; notice_id: string; created_at: number }>('SELECT id, notice_id, created_at FROM notice_events WHERE outgoing_id IS NULL AND created_at < ? ORDER BY created_at LIMIT 200', [now - ORPHAN_MS]);
    for (const { id, notice_id, created_at } of orphans) {
      if (Date.now() > deadline) break;
      await guard(notice_id, async () => {
        const notice = await getNotice(notice_id);
        const late = now - Number(created_at) > LIFE_MS;
        const off = late || !notice || Boolean(await whyInactive(notice));
        assertConnected();
        if (off) await db.execute("UPDATE notice_events SET outgoing_id = '-' WHERE id = ? AND outgoing_id IS NULL", [id]);
        else await attach(notice, id, Number(created_at));
      });
    }
    const due = await db.query<{ id: string }>("SELECT id FROM outgoing WHERE status = 'open' AND send_after <= ? ORDER BY send_after LIMIT 200", [now]);
    for (const { id } of due) if (Date.now() <= deadline) await guard(id, () => close(id));
  } catch (e) {
    // 刚升级、还没执行数据库迁移时没有这些表
    if (!isMissingTable(e)) console.error('[notices] collect failed', String(e).slice(0, 300));
  }
}

const guard = (id: string, run: () => Promise<unknown>) => run().catch((e) => console.error('[notices] failed', { id }, String(e).slice(0, 300)));
