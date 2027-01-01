/** 检查违规和发出前检查共用的文字处理 */

/** 显示不出来的字：零宽字符、变体选择符、韩文填充符这些 */
const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
/** 全角变半角、去掉零宽字符、变小写：这些写法看起来一样，不能绕过去 */
export const normalize = (text: string) => text.normalize('NFKC').replace(INVISIBLE, '').toLowerCase();

/**
 * 一个字一个字地统一写法，同时记下每个字在原文里的位置，才能准确地去掉原文里的那一段。
 * skip：另外跳过的字，例如排版用的 ** 发出去以后看不见
 */
export function mapped(text: string, skip?: RegExp): { text: string; /** 第 i 个字在原文里从哪到哪 */ from: number[]; to: number[] } {
  let out = '';
  const from: number[] = [];
  const to: number[] = [];
  let at = 0;
  for (const char of text) {
    const plain = skip?.test(char) ? '' : normalize(char);
    for (let i = 0; i < plain.length; i++) {
      from.push(at);
      to.push(at + char.length);
    }
    out += plain;
    at += char.length;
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
const LINK = new RegExp(`(?:[a-z][a-z0-9+.-]{1,20}:\\/\\/|www\\.)[^\\s<>"'，。！？、；：（）【】《》「」]+|(?<![a-z0-9@._-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+(?:${ENDINGS})(?![a-z0-9-]|\\.[a-z0-9])(?::\\d+)?(?:[/?#][^\\s<>"'，。！？、；：（）【】《》「」]*)?`, 'gi');

export type Link = { text: string; /** 在传进来的文字里的位置 */ at: number; /** 认不出时是空的，按没放行处理 */ host: string };

export function hostOf(address: string): string {
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(address) ? address : `https://${address}`);
    return /^https?:$/.test(url.protocol) ? url.hostname.toLowerCase().replace(/\.$/, '') : '';
  } catch {
    return '';
  }
}

/** 文字里的网址。隐藏在文字、按钮下面的要另外从原始消息里取 */
export const findLinks = (text: string): Link[] => [...text.matchAll(LINK)].map((match) => {
    // 写成 [文字](网址) 或放在句尾时，后面的括号和标点不是网址
    const [found] = match;
    let end = found.length;
    while (end > 0 && `)].,;:!?'"*_~\``.includes(found[end - 1])) end -= 1;
    const address = found.slice(0, end);
    return { text: address, at: match.index, host: hostOf(address) };
  });

/** 放行了 example.com，它下面的 a.example.com 也放行 */
export const isAllowedHost = (host: string, sites: readonly string[]) => host !== '' && sites.some((site) => host === site || host.endsWith(`.${site}`));

/** 主人填的网址或域名，只留下域名；填得不对返回 null */
export function toSite(input: string): string | null {
  const host = hostOf(input.trim());
  return /^[^.]+(\.[^.]+)+$/.test(host) ? host.replace(/^www\./, '') : null;
}
