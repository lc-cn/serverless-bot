'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';

const keyOf = (botId: string) => `untold:${botId}`;

/** 没设置“有事通知我”的，有人在等时说一声：不打开网页就不会知道 */
export function UntoldNotice({ botId, onOpen }: { botId: string; onOpen: () => void }) {
  const t = useTranslations('ChatPanel');
  const [closed, setClosed] = useState(() => {
    try {
      return localStorage.getItem(keyOf(botId)) !== null;
    } catch {
      return false;
    }
  });
  if (closed) return null;
  return (
    <div className="mb-2 flex items-start gap-1 rounded-lg bg-primary-soft py-1.5 pl-3 pr-1 text-[13px]">
      <p className="min-w-0 flex-1 py-1">
        {t('untold')}{' '}
        <button type="button" className="font-medium text-brand underline underline-offset-4" onClick={onOpen}>
          {t('untoldSet')}
        </button>
      </p>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t('untoldClose')}
        onClick={() => {
          try {
            localStorage.setItem(keyOf(botId), '1');
          } catch {
            // 不能存时只是下次还会看到
          }
          setClosed(true);
        }}
      >
        <X aria-hidden />
      </Button>
    </div>
  );
}
