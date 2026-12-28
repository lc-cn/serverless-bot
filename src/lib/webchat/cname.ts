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
const newResolver = () => new Resolver({ timeout: 2500, tries: 2 });

/** 管这个域名的解析服务器。从域名自己开始往上一级一级找 */
async function nameServers(domain: string): Promise<string[]> {
  const cached = newResolver();
  const labels = domain.split('.');
  for (let i = 0; i < labels.length - 1; i++) {
    const names = await cached.resolveNs(labels.slice(i).join('.')).catch(() => []);
    if (!names.length) continue;
    const found = await Promise.all(names.slice(0, 4).map((name) => cached.resolve4(name).catch(() => [])));
    // 解析服务器的地址由域名的主人填，不能借它访问内网
    return found.flat().filter(isPublicAddress);
  }
  return [];
}

async function ask(resolver: Resolver, domain: string): Promise<CnameLookup> {
  const [cname] = await resolver.resolveCname(domain).catch(orEmpty);
  if (cname) return { cname: clean(cname) };
  return { cname: null, hasAddress: (await resolver.resolve4(domain).catch(orEmpty)).length > 0 };
}

/** 一时查不到时返回 null */
export async function lookupCname(domain: string): Promise<CnameLookup | null> {
  try {
    const servers = await nameServers(domain);
    if (servers.length) {
      const direct = newResolver();
      direct.setServers(servers);
      return await ask(direct, domain);
    }
  } catch {
    // 有的网络不让直接问外面的解析服务器，改用平时的
  }
  return ask(newResolver(), domain).catch(() => null);
}
