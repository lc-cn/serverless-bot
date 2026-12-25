'use client';

import type { ComponentProps } from 'react';
import { Badge as UiBadge } from '@zhin.js/ui';

type UiProps = ComponentProps<typeof UiBadge>;
export type BadgeProps = Omit<UiProps, 'variant'> & { variant?: UiProps['variant'] };

/** @zhin.js/ui 的徽标；不写 variant 时是主色实心，用于需要注意的标记 */
export function Badge({ variant = 'solid', ...props }: BadgeProps) {
  return <UiBadge variant={variant} {...props} />;
}
