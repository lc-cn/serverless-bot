import type { CleanupRule, CleanupSettings } from './cleanup-settings';
import type { Spoken } from './spoken';
import { findPosted, findWord, hostOf, isAllowedHost } from './text';

/** 只看内容就知道违没违规的两条：广告链接、违禁词。不查库，长连接挑消息时也用 */

export type Hit = { rule: CleanupRule; /** 是哪个网址、哪个词 */ found?: string };
type Words = Pick<Spoken, 'text'> & Partial<Pick<Spoken, 'hidden' | 'names'>>;

/** 排版符号显示不出来，夹在中间也认得出 */
const MARKS = /[*_~`|\\]/;
const PLAIN_MARKS = /[*_~`|\\]/g;
/** “加 微 信”“赌.博”“赌🎲博”：中文字之间的空格、符号和表情。逗号、顿号、句号、省略号、波浪号、引号和括号多半真的在断句，不跳过。
 * 只能写成一个字符集：分成几个分支时，同一个字（例如 U+FEFF）几个分支都认，一长串就会把服务卡死 */
const GAPS = /(?<=\p{Script=Han})(?:(?![\n，。！？；：、…～〜,!?;:"'\p{Ps}\p{Pe}\p{Pi}\p{Pf}])[\s\p{P}\p{S}\p{M}\p{Cf}丶丨])+(?=\p{Script=Han})/gu;
/** “刷(单)”：括号、引号里只有一个字 */
const LONELY = /[\p{Ps}\p{Pi}]\s*(\p{Script=Han})\s*[\p{Pe}\p{Pf}]/gu;

/** 一行只写一个字的，连起来读 */
function joinLines(text: string): string {
  if (!text.includes('\n')) return text;
  const single = (x: string | undefined) => x !== undefined && /^\p{Script=Han}$/u.test(x);
  const lines = text.split('\n').map((x) => x.trim()).filter(Boolean);
  return lines.map((x, i) => (single(x) && single(lines[i + 1]) ? x : `${x}\n`)).join('');
}

/** 第一个没放行的网址 */
export function badLink({ text, hidden = [] }: Words, sites: readonly string[]): string | undefined {
  const covered = hidden.find((x) => !isAllowedHost(hostOf(x), sites));
  if (covered) return covered;
  for (const skip of [undefined, MARKS]) {
    const bad = findPosted(text, skip).find((x) => !isAllowedHost(x.host, sites));
    if (bad) return bad.text;
  }
  return undefined;
}

export function badWord({ text, hidden = [], names = [] }: Words, words: readonly string[]): string | undefined {
  if (!words.length) return undefined;
  // 每一处分开看，正文的最后一个字和文件名的第一个字不能连起来
  for (const one of [text, ...names, ...hidden]) {
    const plain = one.replace(PLAIN_MARKS, '');
    const found = findWord(one, words) ?? findWord(plain, words) ?? findWord(joinLines(plain).replace(LONELY, '$1').replace(GAPS, ''), words);
    if (found) return found;
  }
  return undefined;
}

export function contentHit(said: Words, { links, sites, words }: CleanupSettings): Hit | null {
  const link = links ? badLink(said, sites) : undefined;
  if (link) return { rule: 'link', found: link };
  const word = badWord(said, words);
  return word ? { rule: 'word', found: word } : null;
}

const EXCERPT = 300;
/** 记录里留的那一段，一定看得到违规的地方 */
export const excerptOf = (text: string, { found }: Hit) => (found && !Array.from(text).slice(0, EXCERPT).join('').includes(found) ? `${found}\n${text}` : text);
