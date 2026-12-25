'use client';

import { useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { ChevronDown, X } from 'lucide-react';
import { RecipientPicker } from '@/components/schedule/recipient-picker';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { Match } from '@/lib/bots/match-words';
import { namesOf, reach, strangeTags, type Recipient } from '@/lib/canvas/graph';
import { cn } from '@/lib/shared/utils';
import { useEditor } from './editor-context';
import { NOBODY, useJoinWords, useTags } from './kinds';

/** 步骤编辑框里反复用到的几样 */

const splitWords = (text: string) => [...new Set(text.split(/[,，、\n]+/).map((w) => w.trim()).filter(Boolean))].slice(0, 20);

export function Choice<T extends string>({ id, label, value, options, hint, onChange }: { id: string; label: string; value: T | ''; options: { value: T; label: string }[]; hint?: string; onChange: (value: T) => void }) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value} onValueChange={(next) => onChange(next as T)}>
        <SelectTrigger id={id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((x) => (
            <SelectItem key={x.value} value={x.value}>
              {x.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

/** 不常用的设置，平时收起来；填过的打开 */
export function More({ label, filled, children }: { label: string; filled: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(filled);
  return (
    <div className="space-y-4">
      <button
        type="button"
        aria-expanded={open}
        className="inline-flex min-h-8 items-center gap-1 text-[13px] text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-11"
        onClick={() => setOpen(!open)}
      >
        <ChevronDown className={cn('size-4 transition-transform', !open && '-rotate-90')} aria-hidden /> {label}
      </button>
      {open ? children : null}
    </div>
  );
}

const MATCH_OPTIONS = ['contains', 'exact', 'prefix', 'regex'] as const;

/** 看哪些词、怎么才算对上 */
export function Words({ label, hint, value, match, onChange }: { label: string; hint: string; value: string[]; match?: Match; onChange: (patch: { words: string[]; match?: Match }) => void }) {
  const t = useTranslations('Canvas');
  // 逗号还没打完时也要原样显示
  const joinWords = useJoinWords();
  const how = match ?? 'contains';
  const [text, setText] = useState(how === 'regex' ? (value[0] ?? '') : joinWords(value));
  const read = (written: string, as: Match) => ({ words: as === 'regex' ? (written.trim() ? [written.trim().slice(0, 200)] : []) : splitWords(written).map((w) => w.slice(0, 200)), match: as });
  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="step-words">{label}</Label>
        <Input
          id="step-words"
          value={text}
          maxLength={how === 'regex' ? 200 : 1000}
          placeholder={t(how === 'regex' ? 'patternPlaceholder' : 'wordsPlaceholder')}
          onChange={(e) => {
            setText(e.target.value);
            onChange(read(e.target.value, how));
          }}
        />
        <p className="text-xs text-muted-foreground">{how === 'regex' ? t('patternHint') : hint}</p>
      </div>
      <Choice id="step-match" label={t('matchLabel')} value={how} options={MATCH_OPTIONS.map((x) => ({ value: x, label: t(`match.${x}`) }))} onChange={(next) => onChange(read(text, next))} />
    </>
  );
}

/** 选几个人或群 */
export function People({ label, hint, value, onChange }: { label: string; hint: string; value: Recipient[]; onChange: (people: Recipient[]) => void }) {
  const t = useTranslations('Canvas');
  const { bot } = useEditor();
  const [draft, setDraft] = useState<Recipient>(NOBODY);
  const add = (one: Recipient) => {
    const next = { ...one, id: one.id.trim() };
    if (!value.some((p) => p.type === next.type && p.id === next.id)) onChange([...value, next].slice(0, 20));
    setDraft(NOBODY);
  };
  return (
    <div
      className="space-y-2"
      // 手动填了编号，没点“加上”就去做别的，也算加上
      onBlur={(e) => {
        if (draft.id.trim() && !e.currentTarget.contains(e.relatedTarget)) add(draft);
      }}
    >
      {value.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5" aria-label={label}>
          {value.map((p) => (
            <li key={`${p.type}:${p.id}`} className="inline-flex max-w-full items-center gap-1 rounded-md bg-muted py-0.5 pr-0.5 pl-2 text-[13px]">
              <span className="truncate">{p.name || p.id}</span>
              <button type="button" className="grid size-6 shrink-0 place-items-center rounded hover:bg-border focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:size-9" aria-label={t('removeOne', { name: p.name || p.id })} onClick={() => onChange(value.filter((x) => x !== p))}>
                <X className="size-3.5" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {/* 从列表里选的直接加上；手动填的编号要等写完 */}
      <RecipientPicker key={value.length} bot={bot} label={label} value={draft} onChange={(next) => (next.id && next.name ? add(next) : setDraft(next))} />
      {draft.id.trim() ? (
        <Button type="button" variant="outline" size="sm" onClick={() => add(draft)}>
          {t('addOne')}
        </Button>
      ) : null}
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}

/** 走到这一步之前，前面记下了哪些内容 */
export function useNames(id: string): string[] {
  const { nodes, links } = useEditor();
  return namesOf(nodes.filter((n) => n.id !== id && reach(links, n.id).has(id)));
}

/** 点一下，把 {名字} 这类写进正在编辑的那一格 */
export function TagBar({ id }: { id: string }) {
  const t = useTranslations('Canvas');
  const tags = useTags();
  const { nodes } = useEditor();
  const names = useNames(id);
  const box = useRef<HTMLDivElement>(null);
  /** 点按钮前光标在哪一格 */
  const field = useRef<HTMLTextAreaElement | HTMLInputElement | null>(null);
  const start = nodes.find((n) => n.data.kind === 'start')?.data;
  const here = nodes.find((n) => n.id === id)?.data;
  const strange = here ? strangeTags(here, names) : [];
  const event = start?.kind === 'start' ? start.event : 'message';
  const own = [
    ...(event === 'time' || event === 'added' ? [] : [tags.name]),
    ...(event === 'message' || event === 'request' ? [tags.message] : []),
    ...(['join', 'leave', 'request', 'added'].includes(event) ? [tags.group] : []),
    tags.date,
    tags.time,
  ];
  const insert = (tag: string) => {
    const panel = box.current?.closest('[data-step-fields]');
    const fields = [...(panel?.querySelectorAll<HTMLTextAreaElement>('textarea,input[data-tags]') ?? [])];
    const to = fields.find((x) => x === field.current) ?? fields.at(-1);
    if (!to) return;
    to.focus();
    to.setRangeText(tag, to.selectionStart ?? to.value.length, to.selectionEnd ?? to.value.length, 'end');
    const caret = to.selectionStart ?? to.value.length;
    to.dispatchEvent(new Event('input', { bubbles: true }));
    // 重新渲染会把光标移到最后，放回刚写进去的地方
    requestAnimationFrame(() => to.setSelectionRange(caret, caret));
  };
  return (
    <div ref={box} className="space-y-1.5">
      <p className="text-xs text-muted-foreground">{t('tagsHint')}</p>
      <div className="flex flex-wrap gap-1.5">
        {[...names.map((name) => `{${name}}`), ...own].map((tag) => (
          <button
            key={tag}
            type="button"
            className="min-h-7 rounded-md border border-border px-2 text-xs hover:border-primary-line hover:bg-primary-soft focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-9"
            onPointerDown={() => {
              field.current = document.activeElement as HTMLTextAreaElement;
            }}
            onClick={() => insert(tag)}
          >
            {tag}
          </button>
        ))}
      </div>
      {strange.length ? <p role="status" className="text-xs text-warning">{t('strangeTags', { tags: strange.map((x) => `{${x}}`).join(' ') })}</p> : null}
    </div>
  );
}

/** 结果直接发给对方，还是先记下来给后面的步骤用 */
export function KeepOrSend({ value, canSend, defaultName, onChange }: { value?: string; canSend: boolean; defaultName: string; onChange: (save: string | undefined) => void }) {
  const t = useTranslations('Canvas');
  const keeps = value !== undefined || !canSend;
  return (
    <>
      {canSend ? (
        <Choice
          id="step-result"
          label={t('resultLabel')}
          value={keeps ? 'keep' : 'send'}
          options={(['send', 'keep'] as const).map((x) => ({ value: x, label: t(`result.${x}`) }))}
          onChange={(next) => onChange(next === 'keep' ? defaultName : undefined)}
        />
      ) : null}
      {keeps ? <NameField value={value ?? ''} onChange={onChange} /> : null}
    </>
  );
}

export function NameField({ value, onChange }: { value: string; onChange: (name: string) => void }) {
  const t = useTranslations('Canvas');
  return (
    <div className="space-y-2">
      <Label htmlFor="step-name">{t('nameLabel')}</Label>
      <Input id="step-name" maxLength={20} value={value} onChange={(e) => onChange(e.target.value.replace(/[{}]/g, ''))} />
      <p className="text-xs text-muted-foreground">{t('nameUse', { tag: `{${value.trim() || t('defaultName.result')}}` })}</p>
    </div>
  );
}
