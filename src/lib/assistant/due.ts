import { db } from '@/lib/data-layer';
import { isMissingTable } from '@/lib/groups/missing-tables';
import { usableBot } from '@/lib/notices/deliver';
import { enqueue, revive, type Body } from '@/lib/notices/outbox';
import { storage } from '@/lib/persistence';
import { errorForLog } from '@/lib/shared/log-privacy';
import { generateId } from '@/lib/shared/utils';
import { toItem, type Item } from './items';
import { getPerson, isOn, stillTheirs, type Person } from './people';
import { reminding } from './registry';

/**
 * 到点的排进要发的消息。每一步都能重做：占住（queued，写上这一批的编号）→ 排进 outgoing → 算好下一回、改回 open。
 * 断在中间的，下一分钟按同一个批号接着做，不会多发。
 */

/** 晚了这么久的是我们的服务停过，同一个人的合成一条 */
const MERGE_MS = 10 * 60_000;
/** 从排上算起，不从到点算：停了很久也要补上 */
const LIFE_MS = 12 * 60 * 60_000;
const AT_ONCE = 10;

const DUE = "SELECT id, person_id, seq, state, batch, remind_at FROM assistant_items WHERE state IN ('open', 'queued') AND remind_at <= ?";
type Dropped = { id: string; person_id: string };
type Row = { id: string; person_id: string; seq: number; state: string; batch: string | null; remind_at: number };

/** 返回排了几条。排完要接着调 deliverOutgoing */
export async function queueDueItems(now = Date.now()): Promise<number> {
  try {
    const rows = await db.query<Row>(DUE, [now]);
    // 排上以后机器人停了、换了账号，确定没发出去的：现在能发了就接着发那一条，不再算一遍下一回
    const dropped = await db.query<Dropped>(
      `SELECT DISTINCT o.id, i.person_id FROM outgoing o JOIN assistant_items i ON i.batch = o.dedupe_key AND i.person_id = o.source_id
       WHERE o.source_kind = 'assistant' AND o.status = 'cancelled' AND o.reason IN ('botOff', 'changed', 'owner', 'platform') AND i.state = 'open'
         AND NOT EXISTS (SELECT 1 FROM outgoing_targets t WHERE t.outgoing_id = o.id AND (t.state NOT IN ('skipped', 'todo') OR t.error LIKE 'unsure %'))`,
    );
    const people = [...new Set([...rows, ...dropped].map((r) => String(r.person_id)))];
    let queued = 0;
    const work = async () => {
      for (let id = people.shift(); id; id = people.shift()) {
        const mine = rows.filter((r) => String(r.person_id) === id);
        queued += await queueFor(id, mine, dropped.filter((r) => String(r.person_id) === id), now).catch((e) => {
          // 一个人的出错不耽误别人，下一分钟再来
          console.error('[assistant] queue failed', errorForLog(e));
          return 0;
        });
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, work));
    return queued;
  } catch (e) {
    if (!isMissingTable(e)) console.error('[assistant] due items failed', errorForLog(e));
    return 0;
  }
}

async function queueFor(personId: string, rows: Row[], dropped: Dropped[], now: number): Promise<number> {
  const person = await getPerson(personId);
  const config = person && (await storage.getBot(person.botId));
  // 机器人停着时不排也不往后推，恢复以后补上
  if (!person?.agreedAt || !config || !stillTheirs(person, config) || !(await isOn(config.id)) || typeof (await usableBot(config, person.ownerId)) === 'string') return 0;

  for (const { id } of dropped) await revive(id, bodyFor(person), now + LIFE_MS);
  const batches = new Set(rows.filter((r) => r.state === 'queued' && r.batch).map((r) => String(r.batch)));
  const open = rows.filter((r) => r.state === 'open');
  if (open.some((r) => Number(r.remind_at) <= now - MERGE_MS)) {
    // 一句话全部占住：别处同时来的，看到的要么是全部，要么一件都没有
    const batch = generateId();
    await db.execute("UPDATE assistant_items SET due_at = remind_at, state = 'queued', batch = ?, seq = seq + 1 WHERE person_id = ? AND state = 'open' AND remind_at <= ?", [batch, personId, now - MERGE_MS]);
    batches.add(batch);
  }
  for (const r of open.filter((x) => Number(x.remind_at) > now - MERGE_MS)) {
    const batch = generateId();
    const { changes } = await db.execute("UPDATE assistant_items SET due_at = remind_at, state = 'queued', batch = ?, seq = seq + 1 WHERE id = ? AND state = 'open' AND seq = ? AND remind_at <= ?", [batch, r.id, r.seq, now]);
    if (changes) batches.add(batch);
  }
  let queued = dropped.length;
  for (const batch of batches) if (await send(person, batch, now)) queued++;
  return queued;
}

/** 真正的内容发的时候才写，这里不存 */
const bodyFor = (person: Person): Body => ({ message: [{ type: 'text', data: { text: '⏰' } }], targets: [{ type: 'private', id: person.peerId, name: '' }], private: true });

async function send(person: Person, batch: string, now: number): Promise<boolean> {
  const items: Item[] = (await db.query<Record<string, unknown>>("SELECT * FROM assistant_items WHERE batch = ? AND state = 'queued'", [batch])).map(toItem);
  if (!items.length) return false;
  await enqueue({
    botId: person.botId,
    source: { kind: 'assistant', id: person.id },
    key: batch,
    body: bodyFor(person),
    expiresAt: now + LIFE_MS,
  });
  for (const item of items) {
    const next = reminding.advance(item, person, now);
    await db.execute(
      "UPDATE assistant_items SET occurrence_at = ?, remind_at = ?, next_at = ?, nag_count = ?, state = 'open' WHERE id = ? AND seq = ? AND state = 'queued'",
      [pick(next.occurrenceAt, item.occurrenceAt), pick(next.remindAt, item.remindAt), pick(next.nextAt, item.nextAt), next.nagCount ?? item.nagCount, item.id, item.seq],
    );
  }
  return true;
}

const pick = (next: number | null | undefined, old: number | null) => (next === undefined ? old : next);
