'use client';

import { createContext, useContext, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Check, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Overlay } from '@/components/ui/overlay';
import { cn } from '@/lib/shared/utils';

/** 一个页面里有几块、切走后还留着的，用它说清是哪一块没保存 */
export const SaveBarPlace = createContext<{ names: () => string; onDirty: (dirty: boolean) => void; open: () => void } | null>(null);

/** 有没保存的修改时才出现在底部；关闭页面前浏览器会提醒，点别的页面前先问一句 */
export function SaveBar({
  dirty,
  busy,
  onSave,
  onDiscard,
  className,
}: {
  dirty: boolean;
  busy: boolean;
  /** 不传时提交所在的表单 */
  onSave?: () => void;
  onDiscard: () => void;
  className?: string;
}) {
  const t = useTranslations('SaveBar');
  const place = useContext(SaveBarPlace);
  const report = place?.onDirty;
  useEffect(() => {
    report?.(dirty);
    return () => report?.(false);
  }, [report, dirty]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const router = useRouter();
  const [leaving, setLeaving] = useState<string | null>(null);
  useEffect(() => {
    if (!dirty) return;
    const ask = (e: MouseEvent) => {
      const link = (e.target as Element).closest?.('a[href]') as HTMLAnchorElement | null;
      if (!link || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (link.target === '_blank' || link.hasAttribute('download') || link.origin !== location.origin || link.pathname === location.pathname) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setLeaving(link.pathname + link.search + link.hash);
    };
    document.addEventListener('click', ask, true);
    return () => document.removeEventListener('click', ask, true);
  }, [dirty]);
  if (!dirty) return null;
  return (
    <div
      data-save-bar
      className={cn(
        'sticky bottom-3 z-10 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-2xl border border-primary-line bg-card px-4 py-3 shadow-surface-lg',
        className,
      )}
    >
      <p className="text-sm">{t('unsaved')}</p>
      <div className="flex gap-2 max-sm:w-full max-sm:[&>button]:flex-1">
        <Button type="button" variant="ghost" disabled={busy} onClick={onDiscard}>
          {t('discard')}
        </Button>
        <Button type={onSave ? 'button' : 'submit'} disabled={busy} onClick={onSave}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Check aria-hidden />}
          {t('save')}
        </Button>
      </div>
      <Overlay isOpen={leaving !== null} onClose={() => setLeaving(null)} title={place ? t('leaveTitleAt', { name: place.names() }) : t('leaveTitle')}>
        <div className="space-y-5">
          <p className="text-sm">{t('leaveText')}</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => leaving && router.push(leaving)}>
              {t('leave')}
            </Button>
            <Button type="button" onClick={() => {
              setLeaving(null);
              place?.open();
            }}>
              {t(place ? 'back' : 'stay')}
            </Button>
          </div>
        </div>
      </Overlay>
    </div>
  );
}
