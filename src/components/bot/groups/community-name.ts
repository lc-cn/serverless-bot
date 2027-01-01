import { useTranslations } from 'next-intl';

/** QQ 不告诉机器人群名，用编号的最后几位区分 */
export function useCommunityName(platform: string) {
  const t = useTranslations('Groups');
  return ({ id, name }: { id: string; name: string }) => name || t(platform === 'discord' ? 'unnamedServer' : 'unnamed', { tail: id.slice(-4) });
}
