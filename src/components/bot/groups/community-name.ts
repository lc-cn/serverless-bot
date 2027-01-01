import { useLocale } from 'next-intl';
import { unnamedGroup } from '@/lib/groups/label';

/** QQ 不告诉机器人群名，用编号的最后几位区分，和会话页、通知里的叫法一样 */
export function useCommunityName(platform: string) {
  const zh = useLocale().startsWith('zh');
  return ({ id, name }: { id: string; name: string }) => name || unnamedGroup(platform, id, zh);
}
