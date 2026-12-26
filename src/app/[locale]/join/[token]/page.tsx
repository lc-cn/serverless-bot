import { getTranslations } from 'next-intl/server';
import { JoinTeam } from '@/components/bot/join-team';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/page';
import { Link } from '@/i18n/navigation';
import { localizedRedirect } from '@/i18n/server-redirect';
import { auth } from '@/lib/auth/next-auth';
import { findInvite } from '@/lib/bots/members';
import { storage } from '@/lib/persistence';

/** 同事打开邀请链接；没登录的先去登录，登录后回到这里 */
export default async function JoinPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const session = await auth();
  // 登录过期时也要能回到这条链接
  if (!session?.user) return localizedRedirect(`/sign-in?${new URLSearchParams({ callbackUrl: `/join/${token}` })}`);
  const { user } = session;
  const t = await getTranslations('Team');
  const botId = await findInvite(token);
  const bot = botId ? await storage.getBot(botId) : null;
  if (!bot) {
    return (
      <Card className="p-5">
        <EmptyState
          title={t('expired')}
          description={t('expiredHint')}
          action={
            <Button asChild>
              <Link href="/dashboard">{t('home')}</Link>
            </Button>
          }
        />
      </Card>
    );
  }
  return <JoinTeam token={token} bot={{ name: bot.name, platform: bot.platform }} me={user.name || user.email?.split('@')[0] || ''} />;
}
