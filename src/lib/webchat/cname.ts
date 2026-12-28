import { Resolver } from 'node:dns/promises';
import { isPublicAddress } from '@/lib/net/safe-fetch';

/**
 * 直接问域名自己的解析服务器。
 *
 * 平时用的解析服务器会把“没有这条记录”也记住，常见是半小时。商家加记录前查过一次，加好以后就一直查不到。
 */

export type CnameLookup =
  | { cname: string }
  /** 有地址但没有 CNAME：开着 CDN 代理，或者加成了 A 记录 */
  | { cname: null; hasAddress: boolean };

/** 确实没有这条记录，和一时没查到不一样 */
const isMissing = (e: unknown) => ['ENODATA', 'ENOTFOUND'].includes((e as NodeJS.ErrnoException)?.code ?? '');
const orEmpty = (e: unknown): string[] => {
  if (isMissing(e)) return [];
  throw e;
};
const clean = (name: string) => name.toLowerCase().replace(/\.$/, '');
const newResolver = () => new Resolver({ timeout: 2000, tries: 1 });
/** 最多问几台解析服务器、一共等多久。地址由域名的主人填，可以很多，也可以都不通 */
const MAX_SERVERS = 4;
const DIRECT_MS = 8000;

/** 管这个域名的解析服务器，从上一级开始往上找。有一级没查到就算失败，不能去问更上面的：它们只会说没有 */
async function nameServers(resolver: Resolver, domain: string): Promise<string[]> {
  const labels = domain.split('.');
  for (let i = 1; i < labels.length - 1; i++) {
    const zone = labels.slice(i).join('.');
    // 这一级指向了别人的域名，查到的会是别人的解析服务器，不能信
    if ((await resolver.resolveCname(zone).catch(orEmpty)).length) continue;
    const names = await resolver.resolveNs(zone).catch(orEmpty);
    if (!names.length) continue;
    const found = await Promise.all(names.slice(0, MAX_SERVERS).map((name) => resolver.resolve4(name).catch(() => [])));
    // 也不能借它访问内网
    return found.flat().filter(isPublicAddress).slice(0, MAX_SERVERS);
  }
  return [];
}

async function askOwnServers(cached: Resolver, direct: Resolver, domain: string): Promise<CnameLookup | null> {
  const servers = await nameServers(cached, domain);
  if (!servers.length) return null;
  direct.setServers(servers);
  const [cname] = await direct.resolveCname(domain).catch(orEmpty);
  return cname ? { cname: clean(cname) } : { cname: null, hasAddress: (await direct.resolve4(domain).catch(orEmpty)).length > 0 };
}

/** 一时查不到时返回 null */
export async function lookupCname(domain: string): Promise<CnameLookup | null> {
  const resolvers = [newResolver(), newResolver()] as const;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const own = await Promise.race([
    askOwnServers(...resolvers, domain).catch(() => null),
    new Promise<null>((done) => (timer = setTimeout(() => done(null), DIRECT_MS))),
  ]);
  clearTimeout(timer);
  for (const resolver of resolvers) resolver.cancel();
  if (own?.cname) return own;
  // 没问到，或者说没有时，再看平时用的。它说有就算有；它说没有可能是旧的，不算数
  const [cname] = await newResolver().resolveCname(domain).catch(() => []);
  return cname ? { cname: clean(cname) } : own;
}
