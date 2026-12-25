'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Overlay } from '@/components/ui/overlay';
import { useRouter } from '@/i18n/navigation';
import { sendJson } from '@/lib/http/send-json';

export function DeleteBot({ bot }: { bot: { id: string; platform: string; name: string } }) {
  const t = useTranslations('DeleteBot');
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const remove = async () => {
    setBusy(true);
    if (await sendJson(`/api/adapters/${bot.platform}/bots/${bot.id}`, 'DELETE', undefined, t('failed'))) {
      router.replace('/dashboard');
      router.refresh();
    } else {
      setBusy(false);
    }
  };

  return (
    <Card className="flex flex-row flex-wrap items-center justify-between gap-3 p-5">
      <div className="min-w-0 flex-1 basis-60">
        <h2 className="text-base font-semibold">{t('title')}</h2>
        <p className="text-sm text-muted-foreground">{t('hint')}</p>
      </div>
      <Button type="button" variant="danger-text" onClick={() => setOpen(true)}>
        {t('title')}
      </Button>
      <Overlay isOpen={open} onClose={() => setOpen(false)} title={t('confirmTitle', { name: bot.name })}>
        <div className="space-y-5">
          <p className="text-sm">{t('confirm')}</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={() => setOpen(false)}>
              {t('cancel')}
            </Button>
            <Button type="button" variant="destructive" disabled={busy} onClick={() => void remove()}>
              {t('submit')}
            </Button>
          </div>
        </div>
      </Overlay>
    </Card>
  );
}
