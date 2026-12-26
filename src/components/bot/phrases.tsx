'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Overlay } from '@/components/ui/overlay';
import { Textarea } from '@/components/ui/textarea';
import { fillName } from '@/lib/customers/text';
import type { Phrase, PhraseInput } from '@/lib/customers/phrases';
import { cn } from '@/lib/shared/utils';
import type { Phrases } from './use-customer';

/** 同一组的放在一起，组按第一次出现的先后排 */
export function sortByGroup(phrases: Phrase[]): Phrase[] {
  const groups = [...new Set(phrases.map((x) => x.group))];
  return phrases.toSorted((a, b) => groups.indexOf(a.group) - groups.indexOf(b.group));
}

export const optionId = (menuId: string, index: number) => `${menuId}-${index}`;

/** 输入框上方的话术列表。键盘在输入框里操作，这里只管显示和点选 */
export function PhraseMenu({
  id,
  phrases,
  total,
  index,
  callName,
  canSave,
  onPick,
  onPoint,
  onSave,
  onManage,
  canManage,
  onStarters,
}: {
  id: string;
  phrases: Phrase[];
  /** 一共有多少条；0 时可以放入几条常用的 */
  total: number;
  index: number;
  callName: string;
  /** 输入框里有写好的话 */
  canSave: boolean;
  onPick: (phrase: Phrase) => void;
  onPoint: (index: number) => void;
  onSave: () => void;
  onManage: () => void;
  canManage: boolean;
  onStarters: () => Promise<unknown>;
}) {
  const t = useTranslations('Phrases');
  const [adding, setAdding] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [index]);
  return (
    <div
      className="absolute inset-x-0 bottom-full z-20 mb-2 flex max-h-[min(24rem,50dvh)] flex-col overflow-hidden rounded-xl border border-border bg-popover shadow-lg short:max-h-[60dvh]"
      // 点这里不让输入框失去焦点
      onMouseDown={(e) => e.preventDefault()}
    >
      <div ref={list} id={id} role="listbox" aria-label={t('title')} className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {total === 0 ? (
          <div className="space-y-3 p-4 text-center text-sm text-muted-foreground">
            <p>{t('empty')}</p>
            {canManage ? <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={adding}
              onClick={async () => {
                setAdding(true);
                await onStarters();
                setAdding(false);
              }}
            >
              {adding ? <Loader2 className="animate-spin" aria-hidden /> : <Plus aria-hidden />}
              {t('starters')}
            </Button> : null}
          </div>
        ) : phrases.length === 0 ? (
          <p className="p-4 text-center text-sm text-muted-foreground">{t('noMatch')}</p>
        ) : null}
        {phrases.map((x, i) => (
          <div key={x.id}>
            {x.group && x.group !== phrases[i - 1]?.group ? <p className="px-2.5 pb-0.5 pt-2 text-xs text-muted-foreground">{x.group}</p> : null}
            <button
              type="button"
              role="option"
              id={optionId(id, i)}
              aria-selected={i === index}
              tabIndex={-1}
              className={cn('block w-full rounded-lg px-2.5 py-1.5 text-left text-sm', i === index && 'bg-primary-soft')}
              onPointerMove={() => i !== index && onPoint(i)}
              onClick={() => onPick(x)}
            >
              <span className="block truncate font-medium">{x.title}</span>
              <span className="line-clamp-2 break-words text-[13px] text-muted-foreground">{fillName(x.content, callName)}</span>
            </button>
          </div>
        ))}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-t border-border p-1.5">
        {canSave ? (
          <Button type="button" variant="ghost" size="sm" onClick={onSave}>
            <Plus aria-hidden />
            {t('saveThis')}
          </Button>
        ) : null}
        {canManage ? (
          <Button type="button" variant="ghost" size="sm" onClick={onManage}>
            <Pencil aria-hidden />
            {t('manage')}
          </Button>
        ) : null}
        <span className="ml-auto px-2 text-xs text-muted-foreground pointer-coarse:hidden max-pad:hidden">{t('keys')}</span>
      </div>
    </div>
  );
}

export type Editing = 'list' | { id?: string; phrase: PhraseInput; /** 不是从列表里打开的，存完就关掉 */ alone?: boolean };

/** 管理话术：新建、修改、删除 */
export function PhraseDialog({ phrases, editing, onEditing }: { phrases: Phrases; editing: Editing | null; onEditing: (next: Editing | null) => void }) {
  const t = useTranslations('Phrases');
  const list = sortByGroup(phrases.phrases ?? []);
  const form = editing !== null && editing !== 'list' ? editing : null;
  return (
    <Overlay isOpen={editing !== null} onClose={() => onEditing(null)} title={t(!form ? 'title' : form.id ? 'edit' : 'new')} className="sm:max-w-xl">
      {form ? (
        <PhraseForm
          key={form.id ?? 'new'}
          start={form.phrase}
          groups={[...new Set(list.map((x) => x.group))].filter(Boolean)}
          onCancel={() => onEditing(form.alone ? null : 'list')}
          onSave={async (phrase) => {
            if (await (form.id ? phrases.update(form.id, phrase) : phrases.add([phrase]))) onEditing(form.alone ? null : 'list');
          }}
        />
      ) : (
        <div className="space-y-2">
          <Button type="button" size="sm" onClick={() => onEditing({ phrase: { group: '', title: '', content: '' } })}>
            <Plus aria-hidden />
            {t('new')}
          </Button>
          {list.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">{t('empty')}</p> : null}
          <ul className="divide-y divide-border">
            {list.map((x) => (
              <li key={x.id} className="flex items-center gap-1 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">
                    {x.title}
                    {x.group ? <span className="ml-2 text-xs font-normal text-muted-foreground">{x.group}</span> : null}
                  </p>
                  <p className="line-clamp-2 break-words text-[13px] text-muted-foreground">{x.content}</p>
                </div>
                <Button type="button" variant="ghost" size="icon" className="size-9 pointer-coarse:size-11" aria-label={t('editOne', { title: x.title })} onClick={() => onEditing({ id: x.id, phrase: { group: x.group, title: x.title, content: x.content } })}>
                  <Pencil className="size-4" aria-hidden />
                </Button>
                <RemoveButton title={x.title} onRemove={() => phrases.remove(x.id)} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </Overlay>
  );
}

/** 点一下变成“确定删除”，再点才删 */
function RemoveButton({ title, onRemove }: { title: string; onRemove: () => Promise<unknown> }) {
  const t = useTranslations('Phrases');
  const [sure, setSure] = useState(false);
  /** 连点两下时，第二下不算确定 */
  const at = useRef(0);
  return sure ? (
    <Button type="button" variant="destructive" size="sm" autoFocus onBlur={() => setSure(false)} onClick={() => Date.now() - at.current > 500 && void onRemove()}>
      {t('removeSure')}
    </Button>
  ) : (
    <Button type="button" variant="ghost" size="icon" className="size-9 pointer-coarse:size-11" aria-label={t('remove', { title })} onClick={() => {
        at.current = Date.now();
        setSure(true);
      }}>
      <Trash2 className="size-4" aria-hidden />
    </Button>
  );
}

function PhraseForm({ start, groups, onSave, onCancel }: { start: PhraseInput; groups: string[]; onSave: (phrase: PhraseInput) => Promise<void>; onCancel: () => void }) {
  const t = useTranslations('Phrases');
  const id = useId();
  const [value, setValue] = useState(start);
  const [saving, setSaving] = useState(false);
  const content = useRef<HTMLTextAreaElement>(null);
  const insert = (text: string) => {
    const box = content.current!;
    box.setRangeText(text, box.selectionStart, box.selectionEnd, 'end');
    // 选中【】里面的字，直接改成要填的
    if (text.startsWith('【')) box.setSelectionRange(box.selectionStart - text.length + 1, box.selectionStart - 1);
    setValue({ ...value, content: box.value });
    box.focus();
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setSaving(true);
    // 没起名称时用开头几个字
    await onSave({ ...value, title: value.title.trim() || Array.from(value.content.trim().split('\n')[0]).slice(0, 12).join('') });
    setSaving(false);
  };
  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-content`}>{t('content')}</Label>
        <Textarea ref={content} id={`${id}-content`} required maxLength={2000} rows={4} autoFocus value={value.content} placeholder={t.raw('contentExample')} onChange={(e) => setValue({ ...value, content: e.target.value })} />
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => insert(t.raw('nameToken'))}>
            {t('insertName')}
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => insert(t('blankToken'))}>
            {t('insertBlank')}
          </Button>
        </div>
        <p className="text-[13px] text-muted-foreground">{t('insertHint')}</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-title`}>{t('name')}</Label>
          <Input id={`${id}-title`} maxLength={40} value={value.title} placeholder={t('nameExample')} onChange={(e) => setValue({ ...value, title: e.target.value })} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-group`}>{t('group')}</Label>
          <Input id={`${id}-group`} maxLength={20} list={`${id}-groups`} value={value.group} placeholder={t('groupExample')} onChange={(e) => setValue({ ...value, group: e.target.value })} />
          <datalist id={`${id}-groups`}>
            {groups.map((x) => (
              <option key={x} value={x} />
            ))}
          </datalist>
        </div>
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>
          {t('cancel')}
        </Button>
        <Button type="submit" disabled={saving || !value.content.trim()}>
          {saving ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {t('save')}
        </Button>
      </div>
    </form>
  );
}
