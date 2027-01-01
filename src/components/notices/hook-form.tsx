'use client';

import { useTranslations } from 'next-intl';
import type { SourceFormProps } from './source-form';

export function HookForm({}: SourceFormProps<'hook'>) {
  const t = useTranslations('HookNotice');
  return <p className="text-sm text-muted-foreground">{t('soon')}</p>;
}
