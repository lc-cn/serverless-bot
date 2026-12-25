'use client';

import type { ComponentProps } from 'react';
import { SheetContent as BaseSheetContent } from '@zhin.js/ui';

export { Sheet, SheetBody, SheetHeader, SheetTitle } from '@zhin.js/ui';

/** 点提示里的按钮不算点到外面，面板不关 */
export function SheetContent({ onInteractOutside, ...props }: ComponentProps<typeof BaseSheetContent>) {
  return (
    <BaseSheetContent
      {...props}
      onInteractOutside={(e) => {
        if ((e.target as Element | null)?.closest('[data-sonner-toaster]')) e.preventDefault();
        onInteractOutside?.(e);
      }}
    />
  );
}
