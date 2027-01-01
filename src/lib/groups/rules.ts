import type { CleanupRule, CleanupSettings } from './cleanup-settings';
import type { Spoken } from './spoken';
import { findPosted, findWord, hostOf, isAllowedHost } from './text';

/** 只看内容就知道违没违规的两条：广告链接、违禁词。不查库，长连接挑消息时也用 */

export type Hit = { rule: CleanupRule; /** 是哪个网址、哪个词 */ found?: string };
type Words = Pick<Spoken, 'text'> & Partial<Pick<Spoken, 'hidden' | 'names'>>;

/** 排版符号显示不出来，夹在中间也认得出 */
const MARKS = /[*_~`|\\]/;
const PLAIN_MARKS = /[*_~`|\\]/g;
/** “加 微 信”“赌.博”“刷(单)”“赌🎲博”：中文字之间的空格、换行、符号和表情。逗号、句号这些多半真的在断句，不跳过 */
const GAPS = /(?<=\p{Script=Han})(?:(?![，。！？；：,!?;:])[\s\p{P}\p{S}\p{M}\p{Cf}丶丨])+(?=\p{Script=Han})/gu;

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
  const all = [text, ...names, ...hidden].join('\n');
  const plain = all.replace(PLAIN_MARKS, '');
  return findWord(all, words) ?? findWord(plain, words) ?? findWord(plain.replace(GAPS, ''), words);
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
