'use client';

import type { ComponentProps } from 'react';
import { Card as UiCard } from '@zhin.js/ui';
import { cn } from '@/lib/shared/utils';

export { CardHeader, CardTitle, CardDescription, CardContent, CardFooter } from '@zhin.js/ui';

/** 白色卡片；内容从上往下排，间距用 gap-* 设 */
export function Card({ className, ...props }: ComponentProps<typeof UiCard>) {
  return <UiCard className={cn('flex flex-col', className)} {...props} />;
}
