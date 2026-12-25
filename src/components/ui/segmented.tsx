'use client';

import { Segmented as UiSegmented } from '@zhin.js/ui';

/** 二到四个选项里选一个 */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: T; label: string; disabled?: boolean }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <UiSegmented
      role="radiogroup"
      aria-label={label}
      className="w-fit max-w-full overflow-x-auto"
      options={options}
      value={value}
      onValueChange={(next) => onChange(next as T)}
    />
  );
}
