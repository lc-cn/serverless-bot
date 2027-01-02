import { createHash } from 'node:crypto';
import { getKvRedis } from '@/lib/data-layer';
import { outboundFetch } from '@/lib/http/outbound-fetch';
import { openString, sealString } from '@/lib/crypto/secret-box';
import { dateIn, localHour, zonedTime } from '@/lib/shared/schedule-time';
import { getBotSettings } from './bot-settings';
import { hookKind, wechatKey } from './hook-notice';

/**
 * 经 Server酱 Turbo 发到主人的个人微信。免费版每天 5 条，没发成的也算；
 * 微信里只看得到标题，点开才有全文。
 */

const ZONE = 'Asia/Shanghai';
const FREE_PER_DAY = 5;
/** 标题超过 32 个字会被截断 */
const TITLE = 32;
/** 这台服务器请求太多，所有人的都先停一会儿：一直请求就一直不放开 */
const BUSY_SEC = 60 * 60;
const BUSY_KEY = 'bots:wechat-busy';
/** Key 不对时先不再请求，免得白白占用这台服务器的次数 */
const WRONG_KEY_SEC = 10 * 60;
/** 没发成、以后没有别处会再提的，先存着，白天能发了合成一条。最多存这么多、这么久 */
const MISSED_MAX = 30;
/** 每条存这么多字 */
const MISSED_TEXT = 600;
/** 加上第一次 */
const MAX_TRIES = 2;
const MISSED_MS = 3 * 86_400_000;
const MISSED_BOTS = 'bots:wechat-missed-bots';
const SEAL = 'wechat-missed';
const FROM_HOUR = 9;
const TO_HOUR = 21;
const missedKey = (botId: string) => `bots:wechat-missed:${botId}`;

const idOf = (address: string) => createHash('sha256').update(wechatKey(address)).digest('hex').slice(0, 32);
const spentKey = (address: string) => `bots:wechat-spent:${idOf(address)}`;
const wrongKey = (address: string) => `bots:wechat-wrong:${idOf(address)}`;
const wrongReason = (address: string) => getKvRedis().get<string>(wrongKey(address)).catch(() => null);
const untilTomorrow = (now: number) => Math.max(60, Math.ceil(((zonedTime(dateIn(ZONE, 1, now), '00:00', ZONE) ?? now + 3_600_000) - now) / 1000));

/** 今天还发不出去时，返回原因 */
export async function wechatSpent(address: string): Promise<string | null> {
  const kv = getKvRedis();
  const [spent, busy] = await Promise.all([kv.get<string>(spentKey(address)), kv.get<string>(BUSY_KEY)]).catch(() => [null, null]);
  return spent ?? busy ?? null;
}

/** 微信里只看得到这一句，所以要有是谁、什么事、说了什么 */
export function wechatTitle(text: string): string {
  const lines = text.split('\n').map((x) => x.trim()).filter(Boolean);
  // 第一行只写了是哪个机器人时，留给正文
  if (lines.length > 1 && /^(?:机器人|Bot \(机器人\))「.*」$/.test(lines[0])) lines.shift();
  const title = Array.from(lines.slice(0, 2).join(lines[0]?.match(/[：:]$/) ? ' ' : '：'));
  return title.length > TITLE ? `${title.slice(0, TITLE - 1).join('')}…` : title.join('');
}

/** 正文按 Markdown 显示。客人的话原样写出来，不能变成图片、标题或改了字的链接 */
export const wechatBody = (text: string): string =>
  text
    .split('\n')
    .map((line) =>
      line
        .split(/(https?:\/\/[\w\-./?=&%:#+,@;]+)/)
        .map((x, i) => (i % 2 ? x : x.replace(/[\\`*_[\]()!~|]/g, '\\$&').replaceAll('<', '＜').replaceAll('&', '&amp;')))
        .join('')
        .replace(/^(\s*)([#>+=-]|\d+(?=[.)]))/, (_, space: string, mark: string) => (/\d/.test(mark) ? `${space}${mark}\u200b` : `${space}\\${mark}`)),
    )
    .join('\n\n');

/** 可能已经送到了（超时、回应没收完）或对方出错的，最多再试一次，免得重复 */
class Unsure extends Error {}

/** 发一次。今天发不出去、要停一会儿时记下原因再抛出 */
async function send(address: string, text: string): Promise<void> {
  const now = Date.now();
  const kv = getKvRedis();
  const count = await kv.incr(`bots:wechat-count:${idOf(address)}:${dateIn(ZONE, 0, now)}`, 2 * 86_400).catch(() => 0);
  const last = count === FREE_PER_DAY ? '\n\nServer酱 免费版每天 5 条，这是今天第 5 条。如果你用的是免费版，今天后面的明天早上再告诉你。' : '';
  const res = await outboundFetch(address.trim(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ title: wechatTitle(text), desp: wechatBody(text + last) }).toString(),
    redirect: 'manual',
    signal: AbortSignal.timeout(8000),
  }).catch((e) => {
    throw new Unsure(String(e));
  });
  const reply = (await res.json().catch(() => null)) as { code?: number; message?: string } | null;
  if (res.ok && reply?.code === 0) return;
  const reason = reply?.message?.slice(0, 200) || `HTTP ${res.status}`;
  if (res.status === 429) {
    console.error('[notice] Server酱 is refusing this server', reason);
    await kv.set(BUSY_KEY, reason, { ex: BUSY_SEC });
  } else if (/次数|limit/i.test(reason)) await kv.set(spentKey(address), reason, { ex: untilTomorrow(now) });
  else if (/key/i.test(reason)) await kv.set(wrongKey(address), reason, { ex: WRONG_KEY_SEC });
  else throw new Unsure(reason);
  throw new Error(reason);
}

/** keepFor：发不出去时替这个机器人存着，以后补发，返回 kept；不写就直接抛出原因。Key 不对的存了也没用，总是抛出 */
export async function sendWechat(address: string, text: string, keepFor?: string): Promise<'sent' | 'kept'> {
  const wrong = await wrongReason(address);
  if (wrong) throw new Error(wrong);
  let tries = 0;
  try {
    const spent = await wechatSpent(address);
    if (spent) throw new Error(spent);
    await send(address, text);
    return 'sent';
  } catch (e) {
    if (!keepFor || (await wrongReason(address))) throw e;
    if (e instanceof Unsure) tries = 1;
  }
  await keep(keepFor, [{ text: sealString(text.slice(0, MISSED_TEXT), SEAL), at: Date.now(), tries }]);
  return 'kept';
}

type Missed = { text: string; at: number; /** 说不准送到没有的试过几次 */ tries: number };

async function keep(botId: string, missed: Missed[]): Promise<void> {
  const kv = getKvRedis();
  await kv.rpush(missedKey(botId), ...missed);
  await kv.ltrim(missedKey(botId), -MISSED_MAX, -1);
  await kv.rpush(MISSED_BOTS, botId);
}

/** 把存着的合成一条补发；又发不出去就接着存。由每十分钟一次的检查来调，同一时间只有一个 */
export async function sendMissedWechat(now: number, until: number): Promise<void> {
  const hour = localHour(ZONE, now);
  if (hour === null || hour < FROM_HOUR || hour >= TO_HOUR) return;
  const kv = getKvRedis();
  const rows = (await kv.lrange<unknown>(MISSED_BOTS, 0, -1)).map(String);
  if (!rows.length) return;
  await kv.ltrim(MISSED_BOTS, rows.length, -1);
  // 每次顺序不同，没轮到的下次总会轮到
  for (const botId of [...new Set(rows)].sort(() => Math.random() - 0.5)) {
    try {
      if (Date.now() > until) {
        await kv.rpush(MISSED_BOTS, botId);
        continue;
      }
      const { notifyUrl } = await getBotSettings(botId);
      // 换成别的地方了，旧的不再补
      if (hookKind(notifyUrl) !== 'wechat') {
        await kv.del(missedKey(botId));
        continue;
      }
      if ((await wrongReason(notifyUrl)) || (await wechatSpent(notifyUrl))) {
        await kv.rpush(MISSED_BOTS, botId);
        continue;
      }
      // 先取走再发：中途断了宁可少补一次，也不反复发同样的
      const rest = await kv.lrange<Missed>(missedKey(botId), 0, -1);
      await kv.ltrim(missedKey(botId), rest.length, -1);
      const missed = rest.filter((x) => x.at > now - MISSED_MS);
      if (!missed.length) continue;
      const texts = missed.map((x) => openString(x.text, SEAL));
      const head = texts.length === 1 ? `📮 之前没发到：${wechatTitle(texts[0])}` : `📮 之前有 ${texts.length} 件事没发到：${wechatTitle(texts[0])}`;
      try {
        await send(notifyUrl, [head, ...texts].join('\n\n'));
      } catch (e) {
        console.warn('[notice] late WeChat notice failed', { botId }, String(e).slice(0, 120));
        const again = missed.map((x) => (e instanceof Unsure ? { ...x, tries: x.tries + 1 } : x)).filter((x) => x.tries < MAX_TRIES);
        if (again.length) await keep(botId, again);
      }
    } catch (e) {
      console.warn('[notice] late WeChat notice failed', { botId }, String(e).slice(0, 120));
    }
  }
}
