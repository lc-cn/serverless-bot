'use client';

import { useId, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/** 一串词：填一个加一个，点叉去掉。加好、去掉都马上保存 */
export function ChipList({
  label,
  placeholder,
  addLabel,
  removeLabel,
  values,
  max,
  disabled,
  parse,
  onChange,
}: {
  label: string;
  placeholder: string;
  addLabel: string;
  removeLabel: (value: string) => string;
  values: string[];
  max: number;
  disabled: boolean;
  /** 一次可以填好几个。填得不对时返回要显示的原因 */
  parse: (text: string) => string[] | { error: string };
  onChange: (values: string[]) => Promise<boolean>;
}) {
  const id = useId();
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const add = async () => {
    if (!text.trim()) return;
    const parsed = parse(text);
    if (!Array.isArray(parsed)) return setError(parsed.error);
    const next = [...new Set([...values, ...parsed])].slice(0, max);
    if (next.length === values.length || (await onChange(next))) setText('');
  };
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <Input
          id={id}
          className="min-w-0 flex-1"
          value={text}
          placeholder={placeholder}
          autoComplete="off"
          disabled={disabled}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(e) => {
            setText(e.target.value);
            setError('');
          }}
        />
        <Button type="submit" variant="outline" size="icon" title={addLabel} aria-label={addLabel} disabled={disabled || !text.trim()}>
          <Plus aria-hidden />
        </Button>
      </form>
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {values.length ? (
        <ul className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
          {values.map((x) => (
            <li key={x} className="inline-flex max-w-full items-center gap-0.5 rounded-md bg-muted pl-2 text-[13px]">
              <span className="min-w-0 truncate">{x}</span>
              <button
                type="button"
                className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50 pointer-coarse:size-10"
                disabled={disabled}
                title={removeLabel(x)}
                aria-label={removeLabel(x)}
                onClick={() => void onChange(values.filter((y) => y !== x))}
              >
                <X className="size-3.5" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
