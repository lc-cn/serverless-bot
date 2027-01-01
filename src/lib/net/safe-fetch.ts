import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { getPublicAppUrl } from '@/lib/runtime/public-url';
import type { Agent, Dispatcher, ProxyAgent } from 'undici';

/**
 * 访问用户填写的地址（HTTP 步骤、模型、MCP、协议端）时使用，拒绝内网和本机地址。
 *
 * - 建立连接时检查实际解析到的 IP，域名改指内网也会被拦下；
 * - 自行处理跳转，每一跳都重新检查；跨站跳转不带原来的请求头。
 *
 * Cloudflare Workers 用自带的 fetch：它不能自定义解析，但平台只允许连公网地址
 * （wrangler.jsonc 的 global_fetch_strictly_public）。
 *
 * 自部署且需要连本机协议端时，设置 ALLOW_PRIVATE_NETWORK=true 关闭限制。
 */

const MAX_REDIRECTS = 5;

const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
/** IPv6 只放行全球单播 2000::/3，再排除其中能映射到 IPv4 或保留的网段 */
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
const blockedV6 = new BlockList();
blockedV6.addSubnet('2001::', 23, 'ipv6');
blockedV6.addSubnet('2001:db8::', 32, 'ipv6');
blockedV6.addSubnet('2002::', 16, 'ipv6');

export class BlockedAddressError extends Error {
  constructor(target: string) {
    super(`不允许访问内网或本机地址: ${target}`);
    this.name = 'BlockedAddressError';
  }
}

export function privateNetworkAllowed(): boolean {
  return process.env.ALLOW_PRIVATE_NETWORK?.trim().toLowerCase() === 'true';
}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  if (family === 6) return globalV6.check(address, 'ipv6') && !blockedV6.check(address, 'ipv6');
  return false;
}

/** 自动消息的接收地址。从流程里发过去，机器人会自己触发自己 */
function isOwnHook(url: URL): boolean {
  const own = getPublicAppUrl();
  return Boolean(own) && URL.canParse(own) && url.hostname === new URL(own).hostname && /^\/+api\/+hook(?:\/|$)/i.test(url.pathname);
}

/** 检查协议和直接写成 IP 的主机名；域名在建立连接时检查 */
export function assertAllowedUrl(raw: string | URL): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('请求地址无效');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('请求地址只支持 http 和 https');
  }
  if (isOwnHook(url)) throw new Error('不能发到本站的接收地址，会绕成圈');
  if (privateNetworkAllowed()) return url;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && !isPublicAddress(host)) throw new BlockedAddressError(host);
  return url;
}

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number
) => void;

/** 替换连接时的 DNS 解析；任何一个结果是内网地址就整体拒绝 */
export function publicOnlyLookup(hostname: string, options: LookupOptions, callback: LookupCallback) {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, []);
    const list = addresses as LookupAddress[];
    if (list.length === 0 || list.some((a) => !isPublicAddress(a.address))) {
      return callback(new BlockedAddressError(hostname), []);
    }
    if (options.all) return callback(null, list);
    callback(null, list[0].address, list[0].family);
  });
}

function resolvesToPublic(hostname: string): Promise<void> {
  if (isIP(hostname.replace(/^\[|\]$/g, ''))) return Promise.resolve();
  return new Promise((resolve, reject) => {
    publicOnlyLookup(hostname, { all: true }, (err) => (err ? reject(err) : resolve()));
  });
}

let publicAgent: Agent | undefined;
const proxyAgents = new Map<string, ProxyAgent>();

function dispatcherFor(
  { Agent, ProxyAgent }: typeof import('undici'),
  proxy: string | undefined
): Dispatcher | undefined {
  if (proxy) {
    let agent = proxyAgents.get(proxy);
    if (!agent) {
      agent = new ProxyAgent(proxy);
      proxyAgents.set(proxy, agent);
    }
    return agent;
  }
  if (privateNetworkAllowed()) return undefined;
  publicAgent ??= new Agent({ connect: { lookup: publicOnlyLookup as never } });
  return publicAgent;
}

const isWorkers = globalThis.navigator?.userAgent === 'Cloudflare-Workers';

/** 发一次请求，不跟随跳转。undici 按需加载，Workers 用不了 */
async function fetchOnce(url: URL, init: RequestInit, proxy: string | undefined): Promise<Response> {
  if (isWorkers) return fetch(url, { ...init, redirect: 'manual' });
  const undici = await import('undici');
  return (await undici.fetch(url, {
    ...(init as object),
    redirect: 'manual',
    dispatcher: dispatcherFor(undici, proxy),
  })) as unknown as Response;
}

function plainHeaders(init?: HeadersInit): Record<string, string> {
  return Object.fromEntries(new Headers(init).entries());
}

const CROSS_ORIGIN_HEADERS = new Set(['accept', 'accept-language', 'content-type', 'user-agent']);

export interface SafeFetchOptions {
  /** 使用 HTTPS_PROXY / HTTP_PROXY（协议端一直支持代理，其他请求不走） */
  useEnvProxy?: boolean;
}

export async function safeFetch(
  input: string | URL,
  init: RequestInit = {},
  options: SafeFetchOptions = {}
): Promise<Response> {
  const proxy = options.useEnvProxy && !isWorkers
    ? process.env.HTTPS_PROXY || process.env.HTTP_PROXY || undefined
    : undefined;

  let url = assertAllowedUrl(input);
  let method = (init.method ?? 'GET').toUpperCase();
  let headers = plainHeaders(init.headers);
  let body = init.body;

  for (let hop = 0; ; hop++) {
    // 走代理时由代理解析域名，只能在发出前先查一次
    if (proxy && !privateNetworkAllowed()) await resolvesToPublic(url.hostname);

    let response: Response;
    try {
      response = await fetchOnce(url, { method, headers, body, signal: init.signal }, proxy);
    } catch (error) {
      // undici 把连接错误包在 cause 里，直接抛出原因，方便用户看懂
      const cause = (error as { cause?: unknown }).cause;
      throw cause instanceof BlockedAddressError ? cause : error;
    }

    const location = response.headers.get('location');
    if (init.redirect === 'manual' || ![301, 302, 303, 307, 308].includes(response.status) || !location) {
      return response;
    }
    await response.body?.cancel();
    if (init.redirect === 'error') throw new Error('目标地址发生跳转');
    if (hop >= MAX_REDIRECTS) throw new Error('跳转次数过多');

    const next = assertAllowedUrl(new URL(location, url));
    const toGet =
      (response.status === 303 && method !== 'HEAD') ||
      ((response.status === 301 || response.status === 302) && method === 'POST');
    if (toGet) {
      method = 'GET';
      body = undefined;
      headers = Object.fromEntries(
        Object.entries(headers).filter(([k]) => !k.startsWith('content-'))
      );
    }
    if (next.origin !== url.origin) {
      headers = Object.fromEntries(
        Object.entries(headers).filter(([k]) => CROSS_ORIGIN_HEADERS.has(k))
      );
    }
    url = next;
  }
}
