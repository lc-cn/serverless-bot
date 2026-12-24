'use client';

import { useTheme } from 'next-themes';
import { Toaster } from 'sonner';

/** 操作结果提示，跟随浅色和深色主题 */
export function AppToaster() {
  const { resolvedTheme } = useTheme();
  return <Toaster theme={resolvedTheme === 'dark' ? 'dark' : 'light'} position="top-center" richColors closeButton />;
}
