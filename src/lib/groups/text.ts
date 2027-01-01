/** 检查违规和发出前检查共用的文字处理 */

/** 显示不出来的字：零宽字符、变体选择符、韩文填充符这些 */
const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
/** 全角变半角、去掉零宽字符、变小写：这些写法看起来一样，不能绕过去 */
export const normalize = (text: string) => text.normalize('NFKC').replace(INVISIBLE, '').toLowerCase();

/**
 * 一个字一个字地统一写法，同时记下每个字在原文里的位置，才能准确地去掉原文里的那一段。
 * skip：另外跳过的字，例如排版用的 ** 发出去以后看不见。keep：保持原样的字
 */
export function mapped(text: string, { skip, keep }: { skip?: RegExp; keep?: RegExp } = {}): { text: string; /** 第 i 个字在原文里从哪到哪 */ from: number[]; to: number[] } {
  let out = '';
  const from: number[] = [];
  const to: number[] = [];
  // 字母和跟在后面的音标算一个字
  for (const match of text.matchAll(/\P{M}\p{M}*|\p{M}+/gu)) {
    const [char] = match;
    const plain = skip?.test(char) ? '' : keep?.test(char) ? char : normalize(char);
    for (let i = 0; i < plain.length; i++) {
      from.push(match.index);
      to.push(match.index + char.length);
    }
    out += plain;
  }
  return { text: out, from, to };
}

/** 说到了哪个违禁词；没有时返回 undefined */
export function findWord(text: string, words: readonly string[]): string | undefined {
  if (words.length === 0) return undefined;
  const said = normalize(text);
  return words.find((w) => {
    const word = normalize(w).trim();
    return word !== '' && said.includes(word);
  });
}

/** 没写 https:// 的网址，只认常见的结尾，免得把“1.5”“说明.txt”当成网址 */
const ENDINGS = 'com|cn|net|org|me|io|xyz|top|vip|cc|co|info|app|gg|link|shop|site|online|club|tv|ru|in|live|pro|fun|ink|tk|ml|ga|cf|gq|ly|to|so|ai|dev|us|uk|jp|kr|hk|tw|sg|de|fr|eu|biz|icu|win|bet|store|tech|space|website|work|world|life|wang|ltd|group|mobi|name|asia|sh|im|la|ws|pw|click|buzz|today|chat|be|gl|page|plus|one|red|run|zone|art|bio|cam|cyou|sbs|rest|lol|mom|quest|bond|cfd|hair|makeup|monster|autos|boats|homes|yachts|beauty|skin';
/** 一个网址最多看多长，免得很长的怪内容拖慢 */
const LONGEST = 2000;
const LINK = new RegExp(`(?:[a-z][a-z0-9+.-]{1,20}:\\/\\/|www\\.)[^\\s<>"'，。！？、；：（）【】《》「」]{1,${LONGEST}}|(?<![a-z0-9@._-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+(?:${ENDINGS})(?![a-z0-9-]|\\.[a-z0-9])(?::\\d+)?(?:[/?#][^\\s<>"'，。！？、；：（）【】《》「」]{0,${LONGEST}})?`, 'gi');

export type Link = { text: string; /** 在传进来的文字里从哪到哪 */ from: number; to: number; /** 认不出时是空的，按没放行处理 */ host: string };

export function hostOf(address: string): string {
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(address) ? address : `https://${address}`);
    return /^https?:$/.test(url.protocol) ? url.hostname.toLowerCase().replace(/\.$/, '') : '';
  } catch {
    return '';
  }
}

/** 中文标点是网址的结尾，不能变成半角；只有 https：// 里的冒号要变 */
const ENDS = /^[，！？；（）]/;
const COLON = /：(?![/／])/g;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** 网址到哪里为止：后面紧跟着的中文、多出来的右括号和句尾的标点都不算 */
function endOf(found: string): number {
  // [文字](网址) 里的文字到 ]( 为止，不管前面的括号有没有成对
  const label = found.indexOf('](');
  if (label > 0) found = found.slice(0, label);
  let end = found.length;
  // @ 和 \ 后面的才是真正的网站，这样的整段都算，不能只看前面
  const site = found.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#]/, 1)[0];
  if (/[@\\][a-z0-9]/i.test(site) || site.length >= LONGEST) return end;
  const host = /^(?:[a-z][a-z0-9+.-]*:\/\/)?[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?(?=[,~|·])/i.exec(found);
  if (host) return host[0].length;
  const wide = found.search(CJK);
  // 域名还没写完的不能截断：中文也可以是域名的一部分
  if (wide > 0 && /^(?:[a-z][a-z0-9+.-]*:\/\/)?[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?(?:[/?#][\s\S]*)?$/i.test(found.slice(0, wide)) && (/^[^:]*:\/\/[^/?#]*[/?#]/.test(found.slice(0, wide)) || !/^[^/?#]*\./.test(found.slice(wide)))) end = wide;
  let open = 0;
  for (let i = 0; i < end; i++) {
    if (found[i] === '(' || found[i] === '[') open += 1;
    else if ((found[i] === ')' || found[i] === ']') && --open < 0) end = i;
  }
  while (end > 0 && `)].,;:!?'"*_~\``.includes(found[end - 1])) end -= 1;
  return end;
}

/** 文字里的网址，全角、夹着零宽字符的也认得出；直接传原文，不用先 normalize。隐藏在文字、按钮下面的要另外从原始消息里取 */
export function findLinks(text: string, skip?: RegExp): Link[] {
  const plain = mapped(text.replace(COLON, '，'), { skip, keep: ENDS });
  const links: Link[] = [];
  const link = new RegExp(LINK);
  for (let match = link.exec(plain.text); match; match = link.exec(plain.text)) {
    // “App**https://…”去掉 ** 后，前面的字母不是网址的一部分
    const start = match.index + (/^[a-z0-9+.-]+?(?=https?:\/\/)/i.exec(match[0])?.[0].length ?? 0);
    const found = plain.text.slice(start, link.lastIndex);
    const end = endOf(found);
    // 从这个网址真正结束的地方接着找，紧跟着的另一个网址也不漏
    link.lastIndex = start + Math.max(end, 1);
    if (!end) continue;
    const [from, to] = [plain.from[start], plain.to[start + end - 1]];
    links.push({ text: text.slice(from, to), from, to, host: hostOf(found.slice(0, end)) });
  }
  return links;
}

/** 也是常见单词、姓名的结尾，英文句号后面没空格时很像网址 */
const WORDY = 'so|to|in|us|be|la|im|one|run|wang|world|work|life|name|today|group|chat|page|plus|red|art|zone|rest|space';
/** 单独写出来、点不开也看得懂的：“test.sh”“ok.so 我们走吧”“Dr.Wang”“v1.0.cc”。带 https://、www. 或路径的不算 */
const LIKE_WORDS = new RegExp(`^(?!www\\.)(?:[a-z0-9.-]+\\.(?:sh|md|py|rs)|[a-z0-9-]+\\.(?:${WORDY})|v\\d{1,2}(?:\\.\\d{1,2})+\\.[a-z]+)$`);
export const looksLikeWords = (link: string) => LIKE_WORDS.test(normalize(link).replace(/[*_~`|\\]/g, ''));

/** 把点藏起来的写法：evil。cn、evil . cn、evil[.]cn。只认广告常用的、小写的结尾，免得把“iOS。Top 级别”这样的断句当成网址 */
const HIDDEN_DOT = /(?<=[A-Za-z0-9]{2})(?:[^\S\n]*[[(（【][^\S\n]*[.。．][^\S\n]*[\])）】][^\S\n]*|[^\S\n]*[。｡][^\S\n]*|[^\S\n]+\.[^\S\n]+)(?=(?:com|cn|net|org|xyz|top|vip|cc|icu|shop|ru)(?![A-Za-z0-9]))/g;
/** 带端口或路径的 IP。内网的、远程登录和数据库这类端口的不算 */
const IP = /(?<![\w.])(?!(?:0|10|127|192\.168|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])|172\.(?:1[6-9]|2\d|3[01]))\.)(?:\d{1,3}\.){3}\d{1,3}(?::(?!(?:21|22|25|53|1433|3306|3389|5432|6379|27017)(?!\d))\d{2,5}(?!\d)(?:\/[^\s，。！？]*)?|\/[a-z][^\s，。！？]*)/gi;

/** 群友发的话里，多半真的是网址的那些。机器人自己说话时查得更严，直接用 findLinks */
export function findPosted(text: string, skip?: RegExp): { text: string; host: string }[] {
  const links = (x: string) => findLinks(x, skip).filter((y) => !looksLikeWords(y.text));
  const shown = text.replace(HIDDEN_DOT, '.');
  return [...links(text), ...(shown === text ? [] : links(shown)), ...[...text.normalize('NFKC').matchAll(IP)].map(([x]) => ({ text: x, host: hostOf(x) }))];
}

/** 放行了 example.com，它下面的 a.example.com 也放行 */
export const isAllowedHost = (host: string, sites: readonly string[]) => host !== '' && sites.some((site) => host === site || host.endsWith(`.${site}`));

/** 主人填的网址或域名，只留下域名；填得不对返回 null */
export function toSite(input: string): string | null {
  const host = hostOf(input.trim());
  return /^[^.]+(\.[^.]+)+$/.test(host) ? host.replace(/^www\./, '') : null;
}
