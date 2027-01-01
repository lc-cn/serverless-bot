'use client';

import { useTranslations } from 'next-intl';
import type { SourceFormProps } from './source-form';

export function FeedForm({}: SourceFormProps<'feed'>) {
  const t = useTranslations('FeedNotice');
  return <p className="text-sm text-muted-foreground">{t('soon')}</p>;
}
