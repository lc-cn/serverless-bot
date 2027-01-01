import { openString, sealString } from '@/lib/crypto/secret-box';
import { db } from '@/lib/data-layer';
import type { SummaryOutcome, SummarySettings } from './summary-settings';

/**
 * community_summaries 里有三种行：
 * - 一天里分几段写的小结，part 从 0 开始
 * - 写好的总结，part 是 FINAL 加上当天的第几分钟
 * - 总结到了哪里（day 是 state），不按 7 天删除，跟着群一起删
 */
const FINAL = 1000;
const STATE = 'state';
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

const stateText = ({ handled, outcome, at, told, refused }: SummaryState) => JSON.stringify({ handled, outcome, at, told, refused });
export const saveState = (place: Place, state: SummaryState) => put(place, STATE, 0, stateText(state), state.since, FOREVER);

/** 接着原来的进度往下记。这期间被关掉、重新开始了的不记，免得把旧的进度写回去 */
export const moveState = (place: Place, was: SummaryState, next: SummaryState) =>
  db.execute('UPDATE community_summaries SET text = ?, up_to = ? WHERE bot_id = ? AND channel_id = ? AND day = ? AND up_to = ?', [stateText(next), next.since, place.botId, place.id, STATE, was.since]);

/** 关掉了总结：再打开时从那时重新开始，说明也重新发 */
export const dropState = (botId: string, id: string) => db.execute('DELETE FROM community_summaries WHERE bot_id = ? AND channel_id = ? AND day = ?', [botId, id, STATE]);

/** many：这一段里不止一个人在说，条数也够 */
export type Part = { text: string; many: boolean; upTo: number };

/** 这段时间里已经写好的小结，旧的在前 */
export async function listParts({ botId, id }: Place, from: number, to: number): Promise<Part[]> {
  const rows = await db.query<{ text: string; up_to: number }>('SELECT text, up_to FROM community_summaries WHERE bot_id = ? AND channel_id = ? AND day <> ? AND part < ? AND up_to > ? AND up_to <= ? ORDER BY up_to', [botId, id, STATE, FINAL, from, to]);
  return rows.map((r) => ({ ...(JSON.parse(open(botId, r.text)) as Omit<Part, 'upTo'>), upTo: Number(r.up_to) }));
}

export async function addPart(place: Place, { upTo, ...part }: Part, now: number): Promise<void> {
  const day = new Date(now).toISOString().slice(0, 10);
  const last = await db.queryOne<{ part: number | null }>('SELECT MAX(part) AS part FROM community_summaries WHERE bot_id = ? AND channel_id = ? AND day = ? AND part < ?', [place.botId, place.id, day, FINAL]);
  await put(place, day, last?.part == null ? 0 : Number(last.part) + 1, sealString(JSON.stringify(part), sealedFor(place.botId)), upTo, now);
}

const finalKey = (until: number): [string, number] => [new Date(until).toISOString().slice(0, 10), FINAL + Math.floor(until / 60_000) % 1440];

/** 已经写好、还没发出去的，重试时不用再让 AI 写一遍 */
export async function getFinal(place: Place, until: number): Promise<string | null> {
  const row = await db.queryOne<{ text: string }>('SELECT text FROM community_summaries WHERE bot_id = ? AND channel_id = ? AND day = ? AND part = ?', [place.botId, place.id, ...finalKey(until)]);
  return row && open(place.botId, row.text);
}

export const saveFinal = (place: Place, text: string, until: number, now: number) => put(place, ...finalKey(until), sealString(text, sealedFor(place.botId)), until, now);

const RECENT = 100;
export async function listFinals(botId: string): Promise<{ id: string; communityId: string; at: number; text: string }[]> {
  const rows = await db.query<{ channel_id: string; community_id: string; text: string; up_to: number }>('SELECT channel_id, community_id, text, up_to FROM community_summaries WHERE bot_id = ? AND day <> ? AND part >= ? ORDER BY up_to DESC LIMIT ?', [botId, STATE, FINAL, RECENT]);
  // 空的是那天聊得少，没有写
  return rows.map((r) => ({ id: r.channel_id, communityId: r.community_id, at: Number(r.up_to), text: open(botId, r.text) })).filter((x) => x.text);
}
