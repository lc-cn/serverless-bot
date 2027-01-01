import { isIP } from 'node:net';
import { BlockedAddressError, privateNetworkAllowed, safeFetch } from '@/lib/net/safe-fetch';
import { readPlatformSettings } from '@/lib/platform-settings';
import { getPublicAppUrl } from '@/lib/runtime/public-url';

/** 读别人的网站：不给对方添麻烦，也不让人借我们去碰不该碰的地方 */

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 1024 * 1024;
const MAX_HOPS = 4;
/** 一个网站一小时最多读几次，所有人加在一起。GitHub 上每个仓库是一个网址，经得起 */
const perHour = (host: string) => (host === 'github.com' ? 3000 : 300);
/** 填网址时看一下的另外算，每人每个网站一小时这么多 */
const LOOKS_PER_HOUR = 60;
const HOUR_MS = 60 * 60_000;
const MAX_REST_MS = 24 * HOUR_MS;

/** bad 网址不能用；unsupported 不让外面的程序读的平台；banned 管理员不让读；refused 拒绝我们；gone 网页不在了；down 打不开；busy 让我们等一会儿；often 我们自己定的次数用完了；odd 读不懂 */
export type ReadProblem = 'bad' | 'unsupported' | 'banned' | 'refused' | 'gone' | 'down' | 'busy' | 'often' | 'tooBig' | 'odd';
export class ReadError extends Error {
  constructor(
    readonly problem: ReadProblem,
    /** HTTP 状态 */
    readonly status?: number,
    /** 到什么时候再来 */
    readonly until?: number,
  ) {
    super(`${problem}${status ? ` ${status}` : ''}`);
  }
}

const isUnder = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);
/** 要登录，或者内容不在网页里 */
const UNSUPPORTED = ['weibo.com', 'weibo.cn', 'bilibili.com', 'b23.tv', 'weixin.qq.com', 'taobao.com', 'tmall.com', 'tb.cn', 'douyin.com', 'xiaohongshu.com', 'xhslink.com'];

/** 每次跳转都要重新检查 */
function checkAddress(address: string, banned: readonly string[]): URL {
  const url = URL.canParse(address) ? new URL(address) : null;
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) throw new ReadError('bad');
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  // 本机测试时放开端口
  if (!privateNetworkAllowed()) {
    if (url.port || !host.includes('.') || isIP(host)) throw new ReadError('bad');
    const own = getPublicAppUrl();
    if (own && isUnder(host, new URL(own).hostname)) throw new ReadError('bad');
  }
  if (UNSUPPORTED.some((x) => isUnder(host, x))) throw new ReadError('unsupported');
  if (banned.some((x) => isUnder(host, x))) throw new ReadError('banned');
  return url;
}

/** 每个网站读了几次，说过要歇到什么时候。重启后重新数 */
const hosts = new Map<string, { hour: number; count: number; until: number }>();

export function hostOf(address: string): string {
  return URL.canParse(address) ? new URL(address).hostname.toLowerCase().replace(/\.$/, '') : '';
}

/** 这个网站现在能不能读；不能时返回什么时候可以 */
export function restingUntil(address: string, now = Date.now()): number | null {
  const host = hosts.get(hostOf(address));
  if (!host) return null;
  if (host.until > now) return host.until;
  return timesIn(hostOf(address), now) >= perHour(hostOf(address)) ? (host.hour + 1) * HOUR_MS : null;
}

/** 是网站让我们等的，不是我们自己定的次数 */
export const isHeld = (address: string, now = Date.now()): boolean => (hosts.get(hostOf(address))?.until ?? 0) > now;

const timesIn = (name: string, now: number) => (hosts.get(name)?.hour === Math.floor(now / HOUR_MS) ? hosts.get(name)!.count : 0);

function countRead(host: string, now: number): void {
  const hour = Math.floor(now / HOUR_MS);
  if (hosts.size > 5000) for (const [name, x] of hosts) if (x.hour !== hour && x.until < now) hosts.delete(name);
  const before = hosts.get(host);
  hosts.set(host, { hour, count: before?.hour === hour ? before.count + 1 : 1, until: before?.until ?? 0 });
}

/** Retry-After 是秒数或时间 */
function retryAt(header: string | null, now: number): number | undefined {
  if (!header) return undefined;
  const at = /^\d+$/.test(header.trim()) ? now + Number(header) * 1000 : Date.parse(header);
  return Number.isNaN(at) || at <= now ? undefined : Math.min(at, now + MAX_REST_MS);
}

function decode(bytes: Uint8Array, contentType: string): string {
  // 编码写在响应头或内容开头，很多中文网站是 GBK
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 2048));
  const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1] ?? /^\s*<\?xml[^>]{0,200}encoding\s*=\s*["']([\w-]+)/i.exec(head)?.[1] ?? /<meta[^>]{1,200}charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1];
  let decoder = new TextDecoder();
  try {
    if (charset) decoder = new TextDecoder(charset);
  } catch {
    // 不认识的编码按 UTF-8
  }
  return decoder.decode(bytes).replace(/[\0-\x08\x0b\x0c\x0e-\x1f]+/g, '');
}

export type Site = { /** 跳转以后的网址 */ url: string; text: string; /** 太长，后面的没读 */ cut: boolean; etag: string | null; lastModified: string | null };

type Options = { etag?: string | null; lastModified?: string | null; /** 谁在填网址时看，次数算他自己的 */ looker?: string; signal?: AbortSignal };

/** 读一个网址；和上次一样的返回 null。读不到时抛出 ReadError */
export async function readSite(address: string, { etag, lastModified, looker, signal: outer }: Options = {}): Promise<Site | null> {
  const { noticesBlockedHosts: banned } = await readPlatformSettings();
  const signal = outer ? AbortSignal.any([outer, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS);
  const contact = getPublicAppUrl();
  const headers: Record<string, string> = {
    Accept: 'application/atom+xml,application/rss+xml,application/xml;q=0.9,text/html;q=0.8,*/*;q=0.5',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6',
    'User-Agent': `Mozilla/5.0 (compatible; serverless-bot feed reader${contact ? `; +${contact}` : ''})`,
    ...(etag ? { 'If-None-Match': etag } : {}),
    ...(lastModified ? { 'If-Modified-Since': lastModified } : {}),
  };
  let url = checkAddress(address, banned);
  let response: Response;
  let counted = '';
  for (let hop = 0; ; hop++) {
    const now = Date.now();
    const host = hostOf(url.href);
    // 从 http 跳到 https 这样的只算一次
    if (host !== counted) {
      counted = host;
      if ((hosts.get(host)?.until ?? 0) > now) throw new ReadError('busy', undefined, hosts.get(host)!.until);
      const who = looker ? `${looker}\n${host}` : host;
      if (timesIn(who, now) >= (looker ? LOOKS_PER_HOUR : perHour(host))) throw new ReadError('often', undefined, (Math.floor(now / HOUR_MS) + 1) * HOUR_MS);
      countRead(who, now);
    }
    response = await safeFetch(url, { headers, signal, redirect: 'manual' }).catch((e) => {
      throw new ReadError(e instanceof BlockedAddressError ? 'bad' : 'down');
    });
    const location = response.headers.get('location');
    if (![301, 302, 303, 307, 308].includes(response.status) || !location) break;
    await response.body?.cancel();
    if (hop >= MAX_HOPS || !URL.canParse(location, url.href)) throw new ReadError('odd');
    url = checkAddress(new URL(location, url).href, banned);
  }

  const { status } = response;
  if (!response.ok) {
    await response.body?.cancel();
    if (status === 304) return null;
    if (status === 429 || status === 503) {
      const until = retryAt(response.headers.get('retry-after'), Date.now());
      if (until) hosts.set(hostOf(url.href), { hour: 0, count: 0, ...hosts.get(hostOf(url.href)), until });
      throw new ReadError('busy', status, until);
    }
    throw new ReadError(status === 404 || status === 410 ? 'gone' : status >= 500 ? 'down' : 'refused', status);
  }
  const type = response.headers.get('content-type') ?? '';
  if (/^(?:image|video|audio|font)\/|^application\/(?:pdf|zip|octet-stream|msword|vnd\.)/i.test(type)) {
    await response.body?.cancel();
    throw new ReadError('odd');
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  let cut = false;
  try {
    for await (const chunk of (response.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
      chunks.push(chunk.subarray(0, MAX_BYTES - size));
      size += chunk.byteLength;
      if ((cut = size > MAX_BYTES)) break;
    }
  } catch {
    throw new ReadError('down');
  }
  return { url: url.href, text: decode(Buffer.concat(chunks), type), cut, etag: response.headers.get('etag')?.slice(0, 200) ?? null, lastModified: response.headers.get('last-modified')?.slice(0, 100) ?? null };
}
