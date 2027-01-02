import { getTranslations } from 'next-intl/server';
import { AddBot } from '@/components/bot/add-bot';
import { requireAuth } from '@/lib/auth/permissions';
import { listAddBotPlatforms } from '@/lib/bots/add-bot-platforms';
import { hasPermission } from '@/lib/persistence';
import { SkipOnboarding } from './skip-onboarding';

/** 首次登录：没有侧栏的“添加机器人” */
export default async function OnboardingPage() {
  const { user } = await requireAuth();
  if (hasPermission(user.permissions || [], ['bots:create'])) {
    return <AddBot platforms={await listAddBotPlatforms(user)} skippable />;
  }
  const t = await getTranslations('AddBot');
  return (
    <div className="space-y-4 text-center">
      <p>{t('readOnly')}</p>
      <SkipOnboarding label={t('skip')} />
    </div>
  );
}
