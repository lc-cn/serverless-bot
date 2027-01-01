import { getTranslations } from 'next-intl/server';
import { PageCrumb } from '@/components/layout/page-crumb';
import { NewMessage } from '@/components/notices/new-message';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState, PageHeader } from '@/components/ui/page';
import { Link } from '@/i18n/navigation';
import { requireAuth } from '@/lib/auth/permissions';
import { canSendImages } from '@/lib/bots/reply-images';
import { isBotOn } from '@/lib/bots/is-bot-on';
import { NOTICE_KINDS } from '@/lib/notices/settings';
import { storage } from '@/lib/persistence';
import { NOTICE_EXAMPLES, SCHEDULE_EXAMPLES } from '@/lib/shared/schedule-examples';

export default async function NewSchedulePage({ searchParams }: { searchParams: Promise<{ example?: string; bot?: string; start?: string }> }) {
  const { user } = await requireAuth();
  const t = await getTranslations('Dashboard.schedule');
  const all = await storage.getBots(user.id);
  const bots = all.filter(isBotOn);
  const { example: key, bot, start } = await searchParams;
  const example = SCHEDULE_EXAMPLES.find((e) => e.key === key);
  const notice = NOTICE_EXAMPLES.find((e) => e.key === key);
  const n = await getTranslations('Notices.examples');
  /** 从停用的机器人那里点进来的，不能悄悄换成别的机器人 */
  const off = all.find((b) => b.id === bot && !isBotOn(b));
  /** 从哪个机器人里点进来的 */
  const from = all.find((b) => b.id === bot) ?? (all.length === 1 ? all[0] : undefined);
  return (
    <div className="mx-auto max-w-3xl space-y-6 xl:max-w-6xl">
      {from ? <PageCrumb label={from.name} href={`/adapter/${from.platform}/${from.id}`} /> : null}
      <PageHeader title={t('newTask')} description={from && bots.length > 1 ? t('usingBot', { name: from.name }) : undefined} />
      {off ? (
        <Card className="p-5">
          <EmptyState
            illustration="tasks"
            title={t('botIsOff', { name: off.name })}
            action={
              <Button asChild>
                <Link href={`/adapter/${off.platform}/${off.id}`}>{t('openBot')}</Link>
              </Button>
            }
          />
        </Card>
      ) : bots.length > 0 ? (
        <NewMessage
          start={notice?.kind ?? NOTICE_KINDS.find((x) => x === start)}
          suggestedName={notice && n(`${notice.key}.name`)}
          suggestedConfig={notice && 'config' in notice ? notice.config : undefined}
          canUseImages={await canSendImages()}
          bots={bots.map(({ id, name, platform }) => ({ id, name, platform }))}
          botId={bots.some((b) => b.id === bot) ? bot : undefined}
          example={example && { at: example.at, text: t(`examples.${example.key}.text`) }}
        />
      ) : (
        <Card className="p-5">
          <EmptyState
            illustration="tasks"
            title={t('needBot')}
            action={
              <Button asChild>
                <Link href="/adapter/new">{t('addBot')}</Link>
              </Button>
            }
          />
        </Card>
      )}
    </div>
  );
}
