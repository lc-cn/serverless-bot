import { findPosted, mapped } from '@/lib/groups/text';

/** 外面来的文字：谁都能往里写，不能让它 @ 人、藏网址或打乱排版 */

const MAX_TEXT = 200;
const MAX_URL = 500;
/** 换行、制表符变成空格，其余控制字符和看不见的字符去掉 */
const BREAKS = /[\t\n\v\f\r\u0085\u2028\u2029]+/g;
const HIDDEN = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
/** [文字](网址) 在有的平台上只显示文字 */
const MASKED_LINK = /!?\[([^\[\]]{0,500})\]\(\s*<?([^()\s<>]{1,500})>?[^()]{0,200}\)/g;
const WEB = /(?:[a-z][a-z0-9+-]{1,15}:[\\/]{2,}|https?:[\\/]*|www\.)[^\s<>"'，。！？、；：（）【】《》「」]+/gi;
/** 像域名的写法。next.js、report.pdf 也像，所以不删掉，只把点换成全角的：看得懂，点不开 */
const DOT = /(?<=[\p{L}\p{N}])[.．｡](?=\p{L}{2})/gu;

const cut = (text: string, max: number) => {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : text;
};

const GAP = '[\\s.-]{0,2}';
/** 手机号的写法多：(138) 1234-5678、138 – 1234 – 5678 */
const WIDE = '[\\s.()\\p{Pd}]{0,3}';
/** 在统一写法（全角变半角、小写）以后的文字里找 */
const PERSONAL = [
  // 邮箱。长度都有上限，长文字也不会越找越慢
  /[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,5}/g,
  // 身份证号
  new RegExp(`(?<!\\d)\\d(?:${GAP}\\d){16}${GAP}[\\dx](?![\\da-z])`, 'g'),
  // 手机号
  new RegExp(`(?<!\\d)(?:(?:\\+|00)?86${WIDE})?1[3-9](?:${WIDE}\\d){9}(?!\\d)`, 'gu'),
];

/** 像手机号、身份证号或邮箱 */
export const looksPersonal = (text: string): boolean => PERSONAL.some((x) => mapped(text.slice(0, 2000)).text.search(x) >= 0);

/** 网址的路径里，整段是手机号、身份证号或者带邮箱的。文章编号常常是很长的数字，不能都当成号码 */
function personalPath(path: string): boolean {
  let plain = path;
  try {
    plain = decodeURIComponent(path);
  } catch {
    // 不是标准写法，照原样看
  }
  return plain.search(PERSONAL[0]) >= 0 || plain.split(/[/=;,:&]/).some((x) => /^(?:(?:\+|00)?86)?[ -]?1[3-9]\d[ -]?\d{4}[ -]?\d{4}$|^\d{6}(?:19|20)\d\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dx]$/i.test(x));
}

/** 留头留尾，中间换成星号 */
export function maskMiddle(text: string): string {
  const chars = Array.from(text);
  const keep = chars.length <= 2 ? 0 : Math.min(3, Math.floor(chars.length / 3));
  return [...chars.slice(0, keep), ...'*'.repeat(Math.min(8, chars.length - keep * 2)), ...(keep ? chars.slice(-keep) : [])].join('');
}

/** 只遮认得出的手机号、身份证号和邮箱 */
function maskFound(text: string): string {
  for (const pattern of PERSONAL) {
    const plain = mapped(text);
    // 从后往前换，前面的位置不变
    for (const m of [...plain.text.matchAll(pattern)].reverse()) {
      const from = plain.from[m.index];
      const to = plain.to[m.index + m[0].length - 1];
      text = text.slice(0, from) + maskMiddle(text.slice(from, to)) + text.slice(to);
    }
  }
  return text;
}

type Options = {
  max?: number;
  /** 文字里可以带网址 */
  links?: boolean;
  /** 发到群里的：found 只遮认得出的手机号这些，all 整个遮住 */
  mask?: 'found' | 'all';
};

export function cleanText(input: string, { max = MAX_TEXT, links = false, mask }: Options = {}): string {
  let text = String(input).slice(0, max * 4).replace(BREAKS, ' ').replace(HIDDEN, '').replace(/ {2,}/g, ' ').trim();
  // 先去掉看不见的字再遮，不然夹一个就认不出了
  if (mask) text = mask === 'all' ? maskMiddle(text) : maskFound(text);
  text = text.replace(MASKED_LINK, '$1 $2');
  if (!links) {
    text = text.replace(WEB, '');
    for (const { text: found } of findPosted(text)) text = text.replace(found, '');
    text = text.replace(DOT, '．');
  }
  // 各平台的 @ 都写成 <@编号>、<at …> 这样的标签；[CQ: 是 QQ 的一种写法
  text = text.replace(/<(?=[@!#/a-z＠])/gi, '＜').replace(/\[(?=CQ:)/gi, '［').replaceAll('@', '＠');
  return cut(text.replace(/ {2,}/g, ' ').trim(), max);
}

/** 能放进消息里的网址：只要 http 和 https，不带账号密码。不合格的返回 undefined */
export function cleanUrl(input: unknown, mask = false): string | undefined {
  if (typeof input !== 'string' || input.length > MAX_URL) return undefined;
  try {
    const url = new URL(input.trim());
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || url.hostname.startsWith('[')) return undefined;
    // 网址后面带着手机号这些的，不发到群里
    if (mask && ([...url.searchParams].flat().some(looksPersonal) || personalPath(url.pathname) || personalPath(url.hash.slice(1)))) return undefined;
    const href = url.href.replaceAll('[', '%5B').replaceAll(']', '%5D');
    return href.length <= MAX_URL ? href : undefined;
  } catch {
    return undefined;
  }
}
