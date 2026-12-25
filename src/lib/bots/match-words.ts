import type { MatchRule } from '@/types';

export type Where = 'all' | 'private' | 'group';

const escapeRegex = (s: string) => s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

/** 说到任何一个词就算匹配 */
export function toMatch(words: string[]): MatchRule {
  if (words.length === 0) return { type: 'always', pattern: '' };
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

export const environments = (where: Where): ('private' | 'group')[] => (where === 'all' ? ['private', 'group'] : [where]);
