'use client';

import { useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { Check, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/shared/utils';

/** 有没保存的修改时才出现在底部；关闭页面前浏览器会提醒 */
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
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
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
    </div>
  );
}
