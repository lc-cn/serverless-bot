import type { User } from '@/types/auth';

/**
 * 还没看过或跳过新手引导的用户，能创建机器人或流程时先进 `/onboarding`。
 */
export function shouldRedirectToOnboarding(
  user: Pick<User, 'onboardingCompletedAt'> | null,
  permissions: string[],
): boolean {
  if (!user || user.onboardingCompletedAt != null) return false;
  const p = permissions || [];
  return (
    p.includes('roles:create') ||
    p.includes('bots:create') ||
    p.includes('flows:create') ||
    p.includes('agents:manage')
  );
}
