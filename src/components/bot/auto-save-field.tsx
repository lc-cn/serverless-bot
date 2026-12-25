'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Check } from 'lucide-react';
import { cn } from '@/lib/shared/utils';

/** 停下来这么久就存一次，刷新或关掉页面也不会丢 */
const SAVE_AFTER_MS = 800;
const SAVED_SHOWN_MS = 2_000;

/** 点一下就能改，停下来自动存；内容多时换行显示全 */
export function AutoSaveField({
  value,
  label,
  placeholder,
  maxLength,
  className,
  autoFocus,
  disabled,
  multiline,
  onSave,
}: {
  value: string;
  label: string;
  placeholder: string;
  maxLength: number;
  className?: string;
  autoFocus?: boolean;
  disabled: boolean;
  /** 回车换行，而不是填完 */
  multiline?: boolean;
  onSave: (value: string) => Promise<boolean>;
}) {
  const t = useTranslations('Customer');
  const [text, setText] = useState(value);
  const [saved, setSaved] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** 最后一次存下的内容；和它一样就不用再存 */
  const kept = useRef(value);
  /** 还没存完的次数。这时收到的可能是更早那次的结果，不能拿来换掉正在写的 */
  const saving = useRef(0);
  const latest = useRef({ text, value, onSave });
  latest.current = { text, value, onSave };

  // 别处改了就换成新的；正停在这里时先不动，离开时没改过再换
  const follow = useRef(() => {
    const { text, value } = latest.current;
    if (saving.current > 0 || value === kept.current || text.trim() !== kept.current) return;
    kept.current = value;
    // 紧接着可能就要比较有没有改过，等不到下次渲染
    latest.current.text = value;
    setText(value);
  }).current;
  useEffect(() => {
    if (document.activeElement !== box.current) follow();
  }, [value, follow]);
  const fit = useRef(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    // 藏着的时候量不出高度
    if (el.scrollHeight) el.style.height = `${el.scrollHeight + 2}px`;
  }).current;
  useLayoutEffect(fit, [text, fit]);
  // 显示出来、变宽变窄后重新量
  useEffect(() => {
    let width = 0;
    const seen = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width === width) return;
      width = entry.contentRect.width;
      fit();
    });
    seen.observe(box.current!);
    return () => seen.disconnect();
  }, [fit]);

  const flush = useRef(async () => {
    clearTimeout(timer.current);
    const next = latest.current.text.trim();
    if (next === kept.current) return;
    const before = kept.current;
    kept.current = next;
    saving.current++;
    const done = await latest.current.onSave(next);
    saving.current--;
    if (done) {
      setSaved(true);
      setTimeout(() => setSaved(false), SAVED_SHOWN_MS);
    } else if (kept.current === next) kept.current = before;
  }).current;
  useEffect(() => {
    const leave = () => void flush();
    window.addEventListener('pagehide', leave);
    return () => {
      window.removeEventListener('pagehide', leave);
      leave();
    };
  }, [flush]);

  return (
    <span className="relative block">
      <textarea
        ref={box}
        rows={1}
        value={text}
        aria-label={label}
        placeholder={disabled ? '—' : placeholder}
        maxLength={maxLength}
        autoFocus={autoFocus}
        disabled={disabled}
        enterKeyHint={multiline ? undefined : 'done'}
        className={cn(
          'block w-full resize-none overflow-hidden rounded-lg border border-transparent bg-transparent px-2 py-1.5 text-sm outline-none placeholder:text-muted-foreground hover:border-input focus:border-ring disabled:hover:border-transparent pointer-coarse:text-base',
          className,
        )}
        onChange={(e) => {
          setText(multiline ? e.target.value : e.target.value.replace(/\n/g, ' '));
          clearTimeout(timer.current);
          // 清空往往是要重写，离开时还空着才算删掉
          if (e.target.value.trim()) timer.current = setTimeout(() => void flush(), SAVE_AFTER_MS);
        }}
        onBlur={() => {
          follow();
          void flush();
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === 'Enter' && !multiline) {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
      />
      {saved ? (
        <span role="status" className="pointer-events-none absolute -top-2 right-1 flex items-center gap-0.5 rounded bg-card px-1 text-xs text-success">
          <Check className="size-3" aria-hidden />
          {t('saved')}
        </span>
      ) : null}
    </span>
  );
}
