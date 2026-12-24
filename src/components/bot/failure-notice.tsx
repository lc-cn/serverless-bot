import { useTranslations } from 'next-intl';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { LocalTime } from '@/components/ui/local-time';
import { Link } from '@/i18n/navigation';
import type { BotFailure } from '@/lib/bots/failure-alert';
import { modelErrorKind } from '@/lib/bots/model-error';

/** 最近 24 小时里自动回复出过错的提醒 */
export function FailureNotice({ failure, bot }: { failure: BotFailure; bot?: { id: string; platform: string; name: string } }) {
  const t = useTranslations('FailureNotice');
  const kind = modelErrorKind(failure.error);
  return (
    <Alert variant="destructive">
      <AlertTitle>{bot ? t('titleBot', { name: bot.name }) : t('title')}</AlertTitle>
      <AlertDescription className="space-y-1 break-words">
        {kind ? <p>{t(`hint.${kind}`)}</p> : null}
        <p>
          <LocalTime value={failure.at} /> {failure.error}
        </p>
        {bot ? (
          <Link href={`/adapter/${bot.platform}/${bot.id}`} className="underline underline-offset-4">
            {t('open')}
          </Link>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
