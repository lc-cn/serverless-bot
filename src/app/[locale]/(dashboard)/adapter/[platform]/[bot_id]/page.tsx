import { getTranslations } from 'next-intl/server';
import { ArrowLeft, Pencil } from 'lucide-react';
import { Link } from '@/i18n/navigation';
import { BotConnection } from '@/components/bot/bot-connection';
import { BotHomeClient } from '@/components/bot/bot-home-client';
import { BotNotFound } from '@/components/bot/bot-not-found';
import { FailureNotice } from '@/components/bot/failure-notice';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { getLastFailure } from '@/lib/bots/failure-alert';
import { getReplyOptions } from '@/lib/bots/reply-options';
import { getAccessibleBot, requireAuth } from '@/lib/auth/permissions';
import { hasAnyPermission } from '@/lib/persistence';
import '@/adapters';

interface BotPageProps {
  params: Promise<{ platform: string; bot_id: string }>;
}

export default async function BotPage({ params }: BotPageProps) {
  const { platform, bot_id } = await params;
  const session = await requireAuth();
  const bot = await getAccessibleBot(bot_id);
  if (!bot || bot.platform !== platform) return <BotNotFound />;

  const [t, ui] = await Promise.all([getTranslations('BotPage'), getTranslations('Ui')]);
  const [failure, replyOptions] = await Promise.all([
    getLastFailure(bot.id).catch(() => null),
    getReplyOptions(session.user),
  ]);
  const canEdit = hasAnyPermission(session.user.permissions || [], [
    'bots:update',
    'bots:manage',
    'adapters:manage',
  ]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <Button asChild variant="ghost" size="icon">
          <Link href={`/adapter/${platform}`} aria-label={ui('back')}>
            <ArrowLeft className="size-4" />
          </Link>
        </Button>
        <h1 className="min-w-0 truncate text-2xl font-bold">{bot.name}</h1>
        <Badge variant={bot.enabled ? 'success' : 'secondary'}>{ui(bot.enabled ? 'enabled' : 'disabled')}</Badge>
        {canEdit ? (
          <Button asChild variant="outline" size="sm" className="ml-auto">
            <Link href={`/adapter/${platform}/${bot.id}/edit`}>
              <Pencil className="mr-2 size-4" aria-hidden />
              {ui('editConfig')}
            </Link>
          </Button>
        ) : null}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('connection')}</CardTitle>
        </CardHeader>
        <CardContent>
          <BotConnection platform={platform} botId={bot.id} enabled={bot.enabled} canEdit={canEdit} />
        </CardContent>
      </Card>

      {failure ? <FailureNotice failure={failure} /> : null}

      <BotHomeClient
        platform={platform}
        botId={bot.id}
        canSend={canEdit}
        canEditReplies={
          canEdit &&
          bot.ownerId === session.user.id &&
          hasAnyPermission(session.user.permissions || [], ['flows:update', 'flows:manage'])
        }
        replyOptions={replyOptions}
      />
    </div>
  );
}
