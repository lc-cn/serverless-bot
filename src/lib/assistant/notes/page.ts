import { Parser } from 'htmlparser2';
import { readPage } from '@/lib/bots/read-page';
import { allowPageRead } from '@/lib/security/rate-limit';
import { MAX_TEXT } from '../prompt-text';

/** 读转来的网页，只要文字 */

/** 全站同时读几个。同一个人的消息本来就一条条来 */
const MAX_READING = 4;
let reading = 0;

const SKIP = new Set(['script', 'style', 'noscript', 'template', 'svg', 'head', 'nav', 'footer', 'select', 'button']);
const BLOCK = /^(?:p|div|li|tr|h[1-6]|section|article|br|table|ul|ol|dd|dt|blockquote)$/;

export function textOfHtml(html: string): string {
  let out = '';
  let title = '';
  let inTitle = false;
  const skipping: string[] = [];
  const parser = new Parser({
    onopentag(name, attributes) {
      if (name === 'title' && !title) inTitle = true;
      if (name === 'meta' && attributes.property === 'og:title') title = attributes.content ?? title;
      if (SKIP.has(name)) skipping.push(name);
      else if (BLOCK.test(name)) out += '\n';
      else if (name === 'td' || name === 'th') out += ' ';
    },
    ontext(text) {
      if (inTitle) title += text;
      else if (!skipping.length) out += text;
    },
    onclosetag(name) {
      if (name === 'title') inTitle = false;
      const at = skipping.lastIndexOf(name);
      if (at >= 0) skipping.length = at;
      else if (BLOCK.test(name)) out += '\n';
    },
  });
  parser.end(html);
  const body = out.replace(/[^\S\n]+/g, ' ').replace(/ ?\n[\s]*/g, '\n').trim();
  return [title.trim(), body].filter(Boolean).join('\n');
}

/** 打不开、没有字的返回 null */
export async function readLink(personId: string, url: string): Promise<{ text: string } | 'limit' | null> {
  if (reading >= MAX_READING || !(await allowPageRead(personId))) return 'limit';
  reading++;
  try {
    const page = await readPage(/^https?:/i.test(url) ? url : `https://${url}`);
    const text = page.html ? textOfHtml(page.text) : page.text.trim();
    // 只有几个字的多半是“请登录”“环境异常”
    return text.length < 30 ? null : { text: text.slice(0, MAX_TEXT + 1) };
  } catch {
    return null;
  } finally {
    reading--;
  }
}
