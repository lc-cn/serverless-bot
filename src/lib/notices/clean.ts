import { findPosted } from '@/lib/groups/text';

/** 外面来的文字：谁都能往里写，不能让它 @ 人、藏网址或打乱排版 */

const MAX_TEXT = 200;
const MAX_URL = 500;
/** 换行、制表符变成空格，其余控制字符和改变显示方向的字符去掉 */
const BREAKS = /[\t\n\v\f\r\u0085\u2028\u2029]+/g;
const HIDDEN = /[\p{Cc}\p{Cf}\u034f\u115f\u1160\u3164\uffa0]/gu;
/** [文字](网址) 在有的平台上只显示文字 */
const MASKED_LINK = /!?\[([^\[\]]{0,500})\]\(\s*<?([^()\s<>]{1,500})>?[^()]{0,200}\)/g;
/** 邮箱里的 @ 不会提醒人；@everyone 夹在字中间也会，照样换掉 */
const AT = /(?<![\w.+-])@|@(?!(?!everyone\b|here\b|all\b)[\w-]+\.[a-z])/gi;
const WEB = /(?:https?:\/\/|www\.)[^\s<>"'，。！？、；：（）【】《》「」]+/gi;

const cut = (text: string, max: number) => {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : text;
};

export function cleanText(input: string, { max = MAX_TEXT, links = false }: { max?: number; /** 文字里可以带网址 */ links?: boolean } = {}): string {
  let text = String(input).slice(0, max * 20).replace(BREAKS, ' ').replace(HIDDEN, '');
  text = text.replace(MASKED_LINK, '$1 $2');
  if (!links) {
    text = text.replace(WEB, '');
    // 不带 http 的网址
    for (const { text: found } of findPosted(text)) text = text.replace(found, '');
  }
  // 各平台的 @ 都写成 <@编号>、<at …> 这样的标签；[CQ: 是 QQ 的一种写法
  text = text.replace(/<(?=[@!#/a-z])/gi, '＜').replace(/\[(?=CQ:)/gi, '［').replace(AT, '＠');
  return cut(text.replace(/ {2,}/g, ' ').trim(), max);
}

/** 能放进消息里的网址：只要 http 和 https，不带账号密码。不合格的返回 undefined */
export function cleanUrl(input: unknown): string | undefined {
  if (typeof input !== 'string' || input.length > MAX_URL) return undefined;
  try {
    const url = new URL(input.trim());
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return undefined;
    return url.href.length <= MAX_URL ? url.href : undefined;
  } catch {
    return undefined;
  }
}

const PHONE = /(?<!\d)(?:\+?86[- ]?)?1[3-9]\d(?:[- ]?\d{4}){2}(?!\d)/g;
const ID_CARD = /(?<!\d)\d{17}[\dXx](?![\dA-Za-z])/g;
const EMAIL = /[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63})+/g;

/** 像手机号、身份证号或邮箱 */
export const looksPersonal = (text: string): boolean => [PHONE, ID_CARD, EMAIL].some((x) => text.search(x) >= 0);

/** 留头留尾，中间换成星号 */
export function maskMiddle(text: string): string {
  const chars = Array.from(text);
  const keep = chars.length <= 2 ? 0 : Math.min(3, Math.floor(chars.length / 3));
  return [...chars.slice(0, keep), ...'*'.repeat(Math.min(8, chars.length - keep * 2)), ...(keep ? chars.slice(-keep) : [])].join('');
}

/** 发到群里的：标了 personal 的整个遮住，没标的只遮认得出的手机号这些 */
export const maskPersonal = (text: string, personal?: boolean): string => (personal ? maskMiddle(text) : [EMAIL, ID_CARD, PHONE].reduce((s, x) => s.replace(x, maskMiddle), text));
