import { createHash } from 'node:crypto';
import { getKvRedis } from '@/lib/data-layer';
import { normalize } from './text';

/** 每个人最近一分钟说了什么、违规了几次。看刷屏、连着违规和一组图片时用，不进数据库 */

type Said = { id: string; /** 在哪个会话里，Discord 是频道 */ chat: string; at: number; /** 内容的摘要，只用来比是不是同一段话；没写字是空的 */ text: string; short: boolean; album?: string; /** 已经去删过 */ gone?: boolean };
export type Recent = {
  said: Said[];
  /** 最近几次处罚的时间 */
  hits: number[];
  floodAt?: number;
  mutedAt?: number;
  /** 正在办的禁言有几次、最长的多久 */
  muting?: { count: number; longest: number };
  /** 什么时候向平台核对过他不是管理员 */
  checkedAt?: number;
  /** 这几组图片里有一张违规，后到的也一样处理。true 是已经处罚，false 是只记录 */
  albums?: Record<string, boolean>;
};

export const MINUTE_MS = 60_000;
const MAX_PEOPLE = 20_000;
const MAX_SAID = 50;
const KEEP_SEC = 5 * 60;
const people = ((globalThis as { __groupRecent?: Map<string, Recent> }).__groupRecent ??= new Map());
/** Workers 上每个请求可能在不同的地方运行，内存里的看不到 */
const inWorkers = globalThis.navigator?.userAgent === 'Cloudflare-Workers';

/** 读出来改好再放回去。work 里不能等待，同一个人的几条消息才不会互相盖掉 */
export async function withRecent<T>(who: string, work: (recent: Recent) => T): Promise<T> {
  if (inWorkers) {
    const key = `groups:recent:${who}`;
    const recent = (await getKvRedis().get<Recent>(key)) ?? { said: [], hits: [] };
    const result = work(recent);
    await getKvRedis().set(key, recent, { ex: KEEP_SEC });
    return result;
  }
  const recent = people.get(who) ?? { said: [], hits: [] };
  // 放到最后面，人太多时先忘掉最久没说话的
  people.delete(who);
  people.set(who, recent);
  if (people.size > MAX_PEOPLE) people.delete(people.keys().next().value!);
  return work(recent);
}

const FAST_MS = 10_000;
const FAST_COUNT = 8;
/** 同一段话发几遍算刷屏。“哈哈”“+1”这类短的多给几次 */
const SAME_COUNT = 3;
const SAME_SHORT_COUNT = 5;
const SHORT = 10;

/** 原文不留在内存里 */
export function digestOf(text: string): Pick<Said, 'text' | 'short'> {
  const plain = normalize(text).trim();
  return { text: plain && createHash('sha256').update(plain).digest('base64url').slice(0, 22), short: Array.from(plain).length < SHORT };
}

/** 记下这句话，看是不是在刷屏。first：这一阵刷屏里的第一次 */
export function noteSaid(recent: Recent, now: Omit<Said, 'gone'>): { flood: boolean; first: boolean } {
  if (!recent.said.some((x) => x.id === now.id)) recent.said.push(now);
  const latest = Math.max(...recent.said.map((x) => x.at));
  recent.said = recent.said.filter((x) => x.at > latest - MINUTE_MS).slice(-MAX_SAID);
  // 一组图片只算一条
  const count = (some: Said[]) => new Set(some.map((x) => x.album ?? x.id)).size;
  const before = recent.said.filter((x) => x.at <= now.at);
  const fast = count(before.filter((x) => x.at > now.at - FAST_MS)) >= FAST_COUNT;
  const same = now.text !== '' && count(before.filter((x) => x.text === now.text)) >= (now.short ? SAME_SHORT_COUNT : SAME_COUNT);
  if (!fast && !same) return { flood: false, first: false };
  const first = recent.floodAt === undefined || now.at - recent.floodAt > MINUTE_MS;
  recent.floodAt = now.at;
  return { flood: true, first };
}
