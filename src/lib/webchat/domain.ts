import { createHash } from 'node:crypto';
import { db } from '@/lib/data-layer';
import { getPublicAppUrl } from '@/lib/runtime/public-url';
import { lookupCname } from './cname';

/**
 * 商家用自己的域名打开聊天页。
 *
 * 每个机器人有自己的解析目标，域名的 CNAME 指向它就证明域名归这个机器人用，别人抢先填了也没用。
 * 证书由服务器上的 deploy/web-chat-domains.sh 按 verifiedDomains 签发，没装它时不设 WEB_CHAT_CNAME_BASE，页面上不出现这一项。
 */

/** 再长的 Nginx 默认不认（server_names_hash_bucket_size） */
const MAX_LENGTH = 46;
const LABEL = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

const cnameBase = () => process.env.WEB_CHAT_CNAME_BASE?.trim().toLowerCase() || null;

export const cnameTarget = (botId: string): string | null => {
  const base = cnameBase();
  return base && `${createHash('sha256').update(botId).digest('hex').slice(0, 20)}.${base}`;
};

/** 整理成小写的域名，中文域名转成 xn--；填的是网址时只取域名。根域名不能设 CNAME，所以至少三段 */
export function cleanDomain(input: string): string | null {
  const text = input.trim();
  const url = /^https?:\/\//i.test(text) ? text : `https://${text}`;
  if (!URL.canParse(url)) return null;
  const domain = new URL(url).hostname.replace(/\.$/, '');
  const labels = domain.split('.');
  if (domain.length > MAX_LENGTH || labels.length < 3 || !labels.every((l) => l.length <= 63 && LABEL.test(l)) || /^\d+$/.test(labels.at(-1)!)) return null;
  const site = getPublicAppUrl();
  const ours = [cnameBase(), site && new URL(site).hostname].filter((host): host is string => Boolean(host));
  return ours.some((host) => domain === host || domain.endsWith(`.${host}`)) ? null : domain;
}

/** 检查没通过的原因：没有记录、开着代理或加成了 A 记录、指向了别处、这次没查到 */
export type DomainProblem = { kind: 'missing' | 'proxied' | 'unknown' } | { kind: 'elsewhere'; found: string };
export type WebChatDomain = { domain: string; verified: boolean; problem?: DomainProblem };

export async function getDomain(botId: string): Promise<WebChatDomain | null> {
  const row = await db.queryOne<{ domain: string; verified_at: number | null }>('SELECT domain, verified_at FROM web_chat_domains WHERE bot_id = ?', [botId]);
  return row ? { domain: row.domain, verified: row.verified_at !== null } : null;
}

/** 换了域名要重新检查解析 */
export async function setDomain(botId: string, domain: string | null): Promise<void> {
  await db.execute('DELETE FROM web_chat_domains WHERE bot_id = ?', [botId]);
  if (domain) await db.execute('INSERT INTO web_chat_domains (bot_id, domain, verified_at) VALUES (?, ?, NULL)', [botId, domain]);
}

/** 看解析有没有指过来，改走了的也不再算数。指过来了，之前用着同一个域名的机器人就不再用它 */
export async function checkDomain(botId: string): Promise<WebChatDomain | null> {
  const saved = await getDomain(botId);
  if (!saved) return null;
  const found = await lookupCname(saved.domain);
  // 一时查不到，保持原样
  if (!found) return { ...saved, problem: { kind: 'unknown' } };
  if (found.cname !== cnameTarget(botId)) {
    if (saved.verified) await db.execute('UPDATE web_chat_domains SET verified_at = NULL WHERE bot_id = ?', [botId]);
    return { ...saved, verified: false, problem: found.cname !== null ? { kind: 'elsewhere', found: found.cname } : { kind: found.hasAddress ? 'proxied' : 'missing' } };
  }
  if (saved.verified) return saved;
  await db.execute('UPDATE web_chat_domains SET verified_at = NULL WHERE domain = ? AND bot_id <> ?', [saved.domain, botId]);
  await db.execute('UPDATE web_chat_domains SET verified_at = ? WHERE bot_id = ? AND domain = ?', [Date.now(), botId, saved.domain]);
  return getDomain(botId);
}

export async function botOfDomain(domain: string): Promise<string | null> {
  const row = await db.queryOne<{ bot_id: string }>('SELECT bot_id FROM web_chat_domains WHERE domain = ? AND verified_at IS NOT NULL', [domain.toLowerCase()]);
  return row?.bot_id ?? null;
}

export async function verifiedDomains(): Promise<string[]> {
  if (!cnameBase()) return [];
  const rows = await db.query<{ domain: string }>('SELECT DISTINCT domain FROM web_chat_domains WHERE verified_at IS NOT NULL ORDER BY domain');
  return rows.map((row) => row.domain);
}

/** 还没执行数据库迁移时没有这张表，页面上也不出现这一项 */
export const canUseDomains = async (): Promise<boolean> =>
  Boolean(cnameBase()) &&
  db.queryOne('SELECT bot_id FROM web_chat_domains LIMIT 1').then(
    () => true,
    () => false,
  );
