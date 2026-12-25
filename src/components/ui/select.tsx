'use client';

export {
  Select,
  SelectGroup,
  SelectValue,
  SelectTrigger,
  SelectContent,
  SelectItem,
  SelectSeparator,
} from '@zhin.js/ui';

/** 选项分组的标题 */
export function SelectLabel({ children }: { children: React.ReactNode }) {
  return <div className="px-3 pb-1 pt-2 text-xs font-medium text-muted-foreground">{children}</div>;
}
