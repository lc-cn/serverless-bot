'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { useRouter } from '@/i18n/navigation';

/** 不添加机器人，直接进控制台 */
export function SkipOnboarding({ label }: { label: string }) {
  const t = useTranslations('AddBot');
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const skip = async () => {
    setBusy(true);
    const res = await fetch('/api/onboarding/complete', { method: 'POST' }).catch(() => null);
    if (res?.ok) {
      router.push('/dashboard');
      return;
    }
    toast.error(t('skipFailed'));
    setBusy(false);
  };
  return (
    <Button type="button" variant="outline" disabled={busy} onClick={() => void skip()}>
      {label}
    </Button>
  );
}
