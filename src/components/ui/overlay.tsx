'use client';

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
  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className={className} aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <div className="mt-4 min-w-0">{children}</div>
      </DialogContent>
    </Dialog>
  );
}
