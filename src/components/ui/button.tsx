'use client';

import { forwardRef, type ComponentPropsWithoutRef } from 'react';
import { Button as UiButton } from '@zhin.js/ui';
import { cn } from '@/lib/shared/utils';

/** 页面里用的名称对应到 @zhin.js/ui 的样式 */
const VARIANT = {
  default: 'primary',
  secondary: 'secondary',
  outline: 'outline',
  ghost: 'ghost',
  link: 'link',
  /** 危险操作的确认按钮 */
  destructive: 'destructive-solid',
  'danger-text': 'danger-text',
} as const;

export type ButtonProps = Omit<ComponentPropsWithoutRef<typeof UiButton>, 'variant'> & {
  variant?: keyof typeof VARIANT;
};

/** default 是主色实心，一屏最多一个 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(({ variant = 'default', className, ...props }, ref) => (
  <UiButton ref={ref} variant={VARIANT[variant]} className={cn(variant === 'link' && 'text-brand', className)} {...props} />
));
Button.displayName = 'Button';
