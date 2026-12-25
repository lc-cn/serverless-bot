'use client';

import { useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/page';

/** 页面打不开时显示：说清楚内容没有丢，可以重试 */
export function PageError({ error, retry }: { error: unknown; retry: () => void }) {
  const t = useTranslations('PageError');
  useEffect(() => console.error(error), [error]);
  return (
    <div role="alert" className="flex min-h-[60dvh] items-center justify-center p-4">
      <EmptyState
        icon={TriangleAlert}
        title={t('title')}
        description={t('description')}
        action={<Button onClick={() => retry()}>{t('retry')}</Button>}
      />
    </div>
  );
}
