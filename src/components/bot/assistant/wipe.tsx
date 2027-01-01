'use client';

import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Overlay } from '@/components/ui/overlay';

/** 全部删掉之前问一下，也可以连账号一起断开 */
export function WipeDialog({ isOpen, busy, onClose, onWipe }: { isOpen: boolean; busy: boolean; onClose: () => void; onWipe: (unlink: boolean) => void }) {
  const t = useTranslations('Assistant');
  return (
    <Overlay isOpen={isOpen} onClose={onClose} title={t('wipeTitle')}>
      <div className="space-y-5">
        <p className="text-sm">{t('wipeAbout')}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button type="button" variant="danger-text" disabled={busy} onClick={() => onWipe(true)}>
            {t('unlink')}
          </Button>
          <Button type="button" variant="destructive" disabled={busy} onClick={() => onWipe(false)}>
            {t('wipe')}
          </Button>
        </div>
      </div>
    </Overlay>
  );
}
