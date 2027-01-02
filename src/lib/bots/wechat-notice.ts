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
const MISSED_MS = 3 * 86_400_000;
const MISSED_BOTS = 'bots:wechat-missed-bots';
const SEAL = 'wechat-missed';
const FROM_HOUR = 9;
const TO_HOUR = 21;
const missedKey = (botId: string) => `bots:wechat-missed:${botId}`;

const idOf = (address: string) => createHash('sha256').update(wechatKey(address)).digest('hex').slice(0, 32);
const spentKey = (address: string) => `bots:wechat-spent:${idOf(address)}`;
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

/** keepFor：今天发不出去时替这个机器人存着，以后补发；不写就直接抛出原因 */
export async function sendWechat(address: string, text: string, keepFor?: string): Promise<void> {
  const spent = await wechatSpent(address);
  if (spent) {
    if (!keepFor) throw new Error(spent);
    return keep(keepFor, text);
  }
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
  });
  const reply = (await res.json().catch(() => null)) as { code?: number; message?: string } | null;
  if (res.ok && reply?.code === 0) return;
  const reason = reply?.message?.slice(0, 200) || `HTTP ${res.status}`;
  if (res.status === 429) {
    console.error('[notice] Server酱 is refusing this server', reason);
    await kv.set(BUSY_KEY, reason, { ex: BUSY_SEC });
  } else if (/次数|limit/i.test(reason)) await kv.set(spentKey(address), reason, { ex: untilTomorrow(now) });
  else {
    if (/key/i.test(reason)) await kv.set(spentKey(address), reason, { ex: WRONG_KEY_SEC });
    throw new Error(reason);
  }
  if (!keepFor) throw new Error(reason);
  await keep(keepFor, text);
}

async function keep(botId: string, text: string): Promise<void> {
  const kv = getKvRedis();
  await kv.rpush(missedKey(botId), { text: sealString(text, SEAL), at: Date.now() });
  await kv.ltrim(missedKey(botId), -MISSED_MAX, -1);
  await kv.rpush(MISSED_BOTS, botId);
}

/** 把存着的合成一条补发；又发不出去就接着存。由每十分钟一次的检查来调，同一时间只有一个 */
export async function sendMissedWechat(now = Date.now()): Promise<void> {
  const hour = localHour(ZONE, now);
  if (hour === null || hour < FROM_HOUR || hour >= TO_HOUR) return;
  const kv = getKvRedis();
  const rows = (await kv.lrange<unknown>(MISSED_BOTS, 0, -1)).map(String);
  if (!rows.length) return;
  const waiting = new Set<string>();
  for (const botId of new Set(rows)) {
    try {
      const { notifyUrl } = await getBotSettings(botId);
      // 换成别的地方了，旧的不再补
      if (hookKind(notifyUrl) !== 'wechat') {
        await kv.del(missedKey(botId));
        continue;
      }
      const missed = await kv.lrange<{ text: string; at: number }>(missedKey(botId), 0, -1);
      const texts = missed.filter((x) => x.at > now - MISSED_MS).map((x) => openString(x.text, SEAL));
      if (!texts.length) {
        await kv.ltrim(missedKey(botId), missed.length, -1);
        continue;
      }
      const head = texts.length === 1 ? `📮 之前没发到：${wechatTitle(texts[0])}` : `📮 之前有 ${texts.length} 件事没发到：${wechatTitle(texts[0])}`;
      await sendWechat(notifyUrl, [head, ...texts].join('\n\n'));
      // 发的时候又存进来的留着
      await kv.ltrim(missedKey(botId), missed.length, -1);
    } catch (e) {
      waiting.add(botId);
      console.warn('[notice] late WeChat notice failed', { botId }, String(e).slice(0, 120));
    }
  }
  await kv.ltrim(MISSED_BOTS, rows.length, -1);
  for (const botId of waiting) await kv.rpush(MISSED_BOTS, botId);
}
