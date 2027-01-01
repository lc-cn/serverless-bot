import { createHash } from 'node:crypto';
import { Parser } from 'htmlparser2';

/** 别人网站上的内容，可能是坏的，也可能是故意做来拖垮我们的。不展开自定义的实体，套得太深就不读了 */

const MAX_DEPTH = 300;

export class TooDeepError extends Error {}

type Handlers = { open: (tag: string, attribs: Record<string, string>) => void; close: () => void; text: (text: string) => void };

/** 从头到尾读一遍 */
export function scan(source: string, xml: boolean, { open, close, text }: Handlers): void {
  let depth = 0;
  const parser = new Parser(
    {
      onopentag: (tag, attribs) => {
        if (++depth > MAX_DEPTH) throw new TooDeepError('nested too deep');
        open(tag.toLowerCase(), attribs);
      },
      onclosetag: () => {
        depth--;
        close();
      },
      ontext: text,
    },
    { xmlMode: xml },
  );
  parser.write(source);
  parser.end();
}

export const tidy = (text: string) => text.replace(/\s+/g, ' ').trim();

/** 有的标题里写着 &amp; 或 <b>，取出看得见的文字 */
export function plain(text: string): string {
  if (!/&#?\w{1,31};|<\/?(?:a|b|i|u|em|strong|span|font|br|p|div|img|sup|sub|code|mark)\b/i.test(text)) return tidy(text);
  let out = '';
  scan(text, false, { open: (tag) => void (/^(br|p|div|li|tr|h\d)$/.test(tag) && (out += ' ')), close: () => {}, text: (x) => void (out += x) });
  return tidy(out);
}

export const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);

/** 能点开的完整网址；不是 http、太长的返回 undefined */
export function absolute(href: string | undefined, base: string): string | undefined {
  if (!href?.trim() || href.length > 2000) return undefined;
  try {
    const url = new URL(href.trim(), base);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** 比较两个网址是不是同一个：每次打开都会变的部分、http 和 https、带不带 www 都不算。hash：# 后面的也要一样，有的更新列表只靠它区分 */
export function sameAddress(address: string, hash = false): string {
  const url = new URL(address);
  const path = url.pathname.replace(/;jsessionid=[^/;]*/i, '');
  const query = [...url.searchParams].filter(([name]) => !/^(?:utm_\w+|jsessionid|phpsessid|spm|_t|timestamp)$/i.test(name)).map((x) => x.join('='));
  // 只是跳到页面中间的不算，#/news/1 这种是另一篇
  return `${url.host.replace(/^www\./, '')}${path}?${query.join('&')}${hash || /^#[!/]/.test(url.hash) ? url.hash : ''}`;
}

/** 一条内容。keys：认它用的摘要，有一个见过就算见过 */
export type Found = { title: string; url?: string; keys: string[]; at?: number; /** 时间没写时区，可能差几个小时 */ vague?: true };
