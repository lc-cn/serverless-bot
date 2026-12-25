'use client';

import { useLayoutEffect, useRef } from 'react';
import { cn } from '@/lib/shared/utils';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@zhin.js/ui';

/** 带标题的弹窗 */
export function Overlay({
  isOpen,
  onClose,
  children,
  title,
  className,
}: {
  isOpen: boolean;
  onClose: () => void;
  children: React.ReactNode;
  title: string;
  className?: string;
}) {
  /** 打开弹窗的按钮，关闭后焦点回到它上面，用键盘时不用从头找 */
  const opener = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (isOpen) opener.current = document.activeElement;
  }, [isOpen]);
  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className={cn('flex! flex-col overflow-hidden!', className)} aria-describedby={undefined} onCloseAutoFocus={() => (opener.current as HTMLElement | null)?.focus?.()}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        {/* 只滚内容，标题和关闭按钮一直看得到 */}
        <div data-overlay-body className="-mx-2 -mb-2 min-h-0 min-w-0 overflow-y-auto overscroll-contain px-2 pb-2 pt-3">
          {children}
        </div>
      </DialogContent>
    </Dialog>
  );
}
