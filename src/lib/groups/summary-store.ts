import { randomUUID } from 'node:crypto';
import { openString, sealString } from '@/lib/crypto/secret-box';
import { db } from '@/lib/data-layer';
import type { SummaryOutcome, SummarySettings } from './summary-settings';

/**
 * community_summaries 里有这几种行，前两种有聊天内容，day 是日期：
 * - 一天里分几段写的小结，part 从 0 开始
 * - 写好的总结，part 是 FINAL 加上当天的第几分钟
 * - 总结到了哪里（day 是 state），不按 7 天删除，跟着群一起删
 * - 在群里答应过最多留几天（day 是 promise 加天数），总结关掉了也要做到，到期删完才去掉
 * - 这个群删过东西（day 是 erased），text 每次都不同，正在写的据此知道手上的作废了
 */
const FINAL = 1000;
const STATE = 'state';
const PROMISE = 'promise:';
const ERASED = 'erased';
/** 有聊天内容的行：day 是日期，数字排在字母前面 */
const WRITTEN = "day < 'a'";
const FOREVER = 9_000_000_000_000_000;

/** id 是聊天记录所在的会话：Telegram 是群，Discord 是频道 */
export type Place = { botId: string; communityId: string; id: string };
export type SummaryState = {
  /** 这以后的话还没总结过；0 是说明还没发出去，不能开始 */
  since: number;
  /** 哪个时间点的已经办完，不管有没有写成 */
  handled?: number;
  outcome?: SummaryOutcome;
  /** outcome 说的是哪个时间点的 */
  at?: number;
  /** 在群里说过的：发到哪里、记录留几天。改得和说过的不一样时要重新说 */
  told?: Pick<SummarySettings, 'to' | 'keepDays'>;
  /** 最近一次说明没发出去 */
  refused?: boolean;
  /** 正要发哪个时间点的。发完会清掉；再看到它，就是发的时候程序停了，不知道发出去没有 */
  sending?: number;
};

const sealedFor = (botId: string) => `community_summaries:${botId}`;
const open = (botId: string, text: unknown) => openString(String(text), sealedFor(botId));

async function put({ botId, communityId, id }: Place, day: string, part: number, text: string, upTo: number, createdAt: number): Promise<void> {
  await db.execute('REPLACE INTO community_summaries (bot_id, community_id, channel_id, day, part, text, up_to, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [botId, communityId, id, day, part, text, upTo, createdAt]);
}

export async function listStates(botId: string): Promise<Map<string, SummaryState & { communityId: string }>> {
  const rows = await db.query<{ channel_id: string; community_id: string; text: string; up_to: number }>('SELECT channel_id, community_id, text, up_to FROM community_summaries WHERE bot_id = ? AND day = ?', [botId, STATE]);
  return new Map(rows.map((r) => [r.channel_id, { ...(JSON.parse(r.text) as Omit<SummaryState, 'since'>), since: Number(r.up_to), communityId: r.community_id }]));
}

const stateText = ({ handled, outcome, at, told, refused, sending }: SummaryState) => JSON.stringify({ handled, outcome, at, told, refused, sending });
export const saveState = (place: Place, state: SummaryState) => put(place, STATE, 0, stateText(state), state.since, FOREVER);

/** 接着原来的进度往下记。这期间被关掉、重新开始、别的进程改过的不记，返回 false */
export const moveState = async (place: Place, was: SummaryState, next: SummaryState): Promise<boolean> =>
  (await db.execute('UPDATE community_summaries SET text = ?, up_to = ? WHERE bot_id = ? AND channel_id = ? AND day = ? AND up_to = ? AND text = ?', [stateText(next), next.since, place.botId, place.id, STATE, was.since, stateText(was)])).changes > 0;

/** 关掉了总结：再打开时从那时重新开始，说明也重新发。已经答应过的保存天数记下来 */
export async function dropState(botId: string, id: string): Promise<void> {
  const state = (await listStates(botId)).get(id);
  if (state?.told) await addPromise({ botId, communityId: state.communityId, id }, state.told.keepDays, Date.now());
  await db.execute('DELETE FROM community_summaries WHERE bot_id = ? AND channel_id = ? AND day = ?', [botId, id, STATE]);
}

/** until 以前说的话，最多留 keepDays 天 */
export const addPromise = (place: Place, keepDays: number, until: number) => put(place, PROMISE + keepDays, -Math.floor(until / 60_000), String(keepDays), until, FOREVER);

export async function listPromises(): Promise<(Place & { platform: string; keepDays: number; until: number; part: number })[]> {
  const rows = await db.query<{ bot_id: string; community_id: string; channel_id: string; part: number; text: string; up_to: number; platform: string }>(
    'SELECT s.bot_id, s.community_id, s.channel_id, s.part, s.text, s.up_to, b.platform FROM community_summaries s JOIN bots b ON b.id = s.bot_id WHERE s.day LIKE ?',
    [`${PROMISE}%`],
  );
  return rows.map((r) => ({ botId: r.bot_id, communityId: r.community_id, id: r.channel_id, platform: r.platform, keepDays: Number(r.text), until: Number(r.up_to), part: Number(r.part) }));
}
export const dropPromise = ({ botId, id, keepDays, part }: Place & { keepDays: number; part: number }) => dropRow(botId, id, PROMISE + keepDays, part);
const dropRow = (botId: string, id: string, day: string, part: number) => db.execute('DELETE FROM community_summaries WHERE bot_id = ? AND channel_id = ? AND day = ? AND part = ?', [botId, id, day, part]);

/**
 * 删掉一个群写好的小结和总结。要在聊天记录、“不总结我”都改好以后调用：
 * 先换记号再删，正在写的存完会核对记号，对不上就把刚存的删掉。
 */
export async function forgetWritten(botId: string, communityId: string, { unsentOnly = false } = {}): Promise<void> {
  await put({ botId, communityId, id: communityId }, ERASED, 0, randomUUID(), 0, Date.now());
  if (!unsentOnly) {
    await db.execute(`DELETE FROM community_summaries WHERE bot_id = ? AND community_id = ? AND ${WRITTEN}`, [botId, communityId]);
    return;
  }
  for (const [id, state] of await listStates(botId)) {
    if (state.communityId === communityId) await db.execute(`DELETE FROM community_summaries WHERE bot_id = ? AND channel_id = ? AND up_to > ? AND ${WRITTEN}`, [botId, id, state.since]);
  }
}

/** 开始看聊天记录以前记下，写完再比：变了就是中间删过东西，或者关掉过 */
export async function markOf({ botId, communityId, id }: Place): Promise<string> {
  const rows = await db.query<{ day: string; text: string; up_to: number }>(
    'SELECT day, text, up_to FROM community_summaries WHERE bot_id = ? AND ((channel_id = ? AND day = ?) OR (channel_id = ? AND day = ?)) ORDER BY day',
    [botId, id, STATE, communityId, ERASED],
  );
  return rows.map((r) => (r.day === STATE ? `since ${r.up_to}` : r.text)).join('|');
}

/** many：这一段里不止一个人在说，条数也够 */
export type Part = { text: string; many: boolean; upTo: number };

/** 这段时间里已经写好的小结，旧的在前 */
export async function listParts({ botId, id }: Place, from: number, to: number): Promise<Part[]> {
  const rows = await db.query<{ text: string; up_to: number }>('SELECT text, up_to FROM community_summaries WHERE bot_id = ? AND channel_id = ? AND day < ? AND part < ? AND up_to > ? AND up_to <= ? ORDER BY up_to', [botId, id, 'a', FINAL, from, to]);
  return rows.map((r) => ({ ...(JSON.parse(open(botId, r.text)) as Omit<Part, 'upTo'>), upTo: Number(r.up_to) }));
}

/** 存不下来（中间删过东西）时返回 false */
export async function addPart(place: Place, { upTo, ...part }: Part, now: number, mark: string): Promise<boolean> {
  const day = new Date(now).toISOString().slice(0, 10);
  const last = await db.queryOne<{ part: number | null }>('SELECT MAX(part) AS part FROM community_summaries WHERE bot_id = ? AND channel_id = ? AND day = ? AND part < ?', [place.botId, place.id, day, FINAL]);
  return putIfSame(place, day, last?.part == null ? 0 : Number(last.part) + 1, sealString(JSON.stringify(part), sealedFor(place.botId)), upTo, now, mark);
}

async function putIfSame(place: Place, day: string, part: number, text: string, upTo: number, now: number, mark: string): Promise<boolean> {
  await put(place, day, part, text, upTo, now);
  if ((await markOf(place)) === mark) return true;
  await dropRow(place.botId, place.id, day, part);
  return false;
}

const finalKey = (until: number): [string, number] => [new Date(until).toISOString().slice(0, 10), FINAL + Math.floor(until / 60_000) % 1440];

/** 已经写好、还没发出去的，重试时不用再让 AI 写一遍 */
export async function getFinal(place: Place, until: number): Promise<string | null> {
  const row = await db.queryOne<{ text: string }>('SELECT text FROM community_summaries WHERE bot_id = ? AND channel_id = ? AND day = ? AND part = ?', [place.botId, place.id, ...finalKey(until)]);
  return row && open(place.botId, row.text);
}

/** 存不下来（中间删过东西）时返回 false */
export const saveFinal = (place: Place, text: string, until: number, now: number, mark: string) => putIfSame(place, ...finalKey(until), sealString(text, sealedFor(place.botId)), until, now, mark);

const RECENT = 100;
export async function listFinals(botId: string): Promise<{ id: string; communityId: string; at: number; text: string }[]> {
  const rows = await db.query<{ channel_id: string; community_id: string; text: string; up_to: number }>('SELECT channel_id, community_id, text, up_to FROM community_summaries WHERE bot_id = ? AND day <> ? AND part >= ? ORDER BY up_to DESC LIMIT ?', [botId, STATE, FINAL, RECENT]);
  // 空的是那天聊得少，没有写
  return rows.map((r) => ({ id: r.channel_id, communityId: r.community_id, at: Number(r.up_to), text: open(botId, r.text) })).filter((x) => x.text);
}
