import type { MatchType } from '@/types';

/** Dashboard.triggerEditor 里的文案 key */
export const MATCH_LABEL = {
  always: 'matchAlways',
  keyword: 'matchKeyword',
  contains: 'matchContains',
  prefix: 'matchPrefixOpt',
  suffix: 'matchSuffix',
  exact: 'matchExact',
  regex: 'matchRegex',
} as const satisfies Record<MatchType, string>;
