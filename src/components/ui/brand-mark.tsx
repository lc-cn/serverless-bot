import { cn } from '@/lib/shared/utils';

/** 产品标志：对话气泡里的一道闪电，颜色跟着主题的品牌色 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" fill="none" aria-hidden className={cn('size-8 shrink-0', className)}>
      <rect width="64" height="64" rx="18" fill="hsl(var(--console-brand))" />
      <path
        d="M32 14c-10.5 0-19 7-19 16 0 5 2.7 9.4 6.9 12.300L18.5 50l8.2-4.400c1.7.3 3.5.4 5.3.4 10.5 0 19-7 19-16s-8.5-16-19-16Z"
        fill="hsl(var(--console-brand-foreground))"
      />
      <path d="M34.5 20.5 25.5 32h5.700l-1.7 8 9-11.500h-5.700l1.7-8Z" fill="hsl(var(--console-brand))" />
    </svg>
  );
}
