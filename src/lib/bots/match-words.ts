import type { MatchRule } from '@/types';

export type Where = 'all' | 'private' | 'group';

export const escapeRegex = (s: string) => s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

/** 说到、一字不差、以它开头、按自己写的规则（正则） */
export const MATCHES = ['contains', 'exact', 'prefix', 'regex'] as const;
export type Match = (typeof MATCHES)[number];

/** 有任何一个词对得上就算匹配 */
export function toMatch(words: string[], how: Match = 'contains'): MatchRule {
  if (words.length === 0) return { type: 'always', pattern: '' };
  if (how === 'regex') return { type: 'regex', pattern: words[0], ignoreCase: true };
  const any = `^\\s*(?:${words.map(escapeRegex).join('|')})`;
  if (how !== 'contains') return { type: 'regex', pattern: how === 'exact' ? `${any}\\s*$` : any, ignoreCase: true };
  if (words.length === 1) return { type: 'contains', pattern: words[0], ignoreCase: true };
  return { type: 'regex', pattern: words.map(escapeRegex).join('|'), ignoreCase: true };
}

/** toMatch 的反向；不是由它生成的规则返回 null */
export function toWords(match: MatchRule): string[] | null {
  if (match.type === 'always') return [];
  if (match.type === 'contains') return [match.pattern];
  if (match.type !== 'regex' || !match.ignoreCase) return null;
  // 没有转义的 | 才是分隔
  const words = (match.pattern.match(/(?:\\.|[^|\\])+/g) ?? []).map((w) => w.replace(/\\(.)/g, '$1'));
  return words.length > 1 && toMatch(words).pattern === match.pattern ? words : null;
}

/** 这条规则要求整句话就是某个词 */
export const isWhole = ({ type, pattern }: MatchRule) => type === 'regex' && pattern.startsWith('^\\s*(?:') && pattern.endsWith(')\\s*$');

export const environments = (where: Where): ('private' | 'group')[] => (where === 'all' ? ['private', 'group'] : [where]);
