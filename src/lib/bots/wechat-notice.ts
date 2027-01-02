import { createHash } from 'node:crypto';
import { getKvRedis } from '@/lib/data-layer';
import { outboundFetch } from '@/lib/http/outbound-fetch';
import { dateIn, zonedTime } from '@/lib/shared/schedule-time';
import { wechatKey } from './hook-notice';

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
        .split(/(https?:\/\/[^\s<>"'）」]+)/)
        .map((x, i) => (i % 2 ? x : x.replace(/[\\`*_[\]~|]/g, '\\$&').replaceAll('<', '＜').replaceAll('&', '&amp;')))
        .join('')
        .replace(/^(\s*)([#>+=-]|\d+(?=[.)]))/, (_, space: string, mark: string) => (/\d/.test(mark) ? `${space}${mark}\u200b` : `${space}\\${mark}`)),
    )
    .join('\n\n');

export async function sendWechat(address: string, text: string, now = Date.now()): Promise<void> {
  const spent = await wechatSpent(address);
  if (spent) throw new Error(spent);
  const kv = getKvRedis();
  const count = await kv.incr(`bots:wechat-count:${idOf(address)}:${dateIn(ZONE, 0, now)}`, 2 * 86_400).catch(() => 0);
  const last = count === FREE_PER_DAY ? '\n\nServer酱 免费版每天 5 条，这是今天第 5 条。今天后面的发不到微信，还在等的客人明天早上再提醒你。' : '';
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
  throw new Error(reason);
}
