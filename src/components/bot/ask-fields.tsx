'use client';

import { useTranslations } from 'next-intl';
import { Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { MAX_ASK_LABEL, MAX_ASKS, type AskItem } from '@/lib/customers/ask';
import { FIELD_KEYS, type FieldKey } from '@/lib/customers/fields';

/** 常用的几项，名称和客户资料里的一样，问法先写好 */
export function useAskItem() {
  const t = useTranslations('AskFields');
  const c = useTranslations('Customer');
  return (key: FieldKey): AskItem => ({ key, label: c(`field.${key}`), question: t(`question.${key}`) });
}

/** 问哪几项、怎么问。按顺序一句一句问 */
export function AskFields({ id, items, onChange }: { id: string; items: AskItem[]; onChange: (items: AskItem[]) => void }) {
  const t = useTranslations('AskFields');
  const itemOf = useAskItem();
  const add = (item: AskItem) => {
    onChange([...items, item]);
    setTimeout(() => {
      const field = document.getElementById(`${id}-ask-${items.length}`);
      if (item.key === 'custom') field?.focus({ preventScroll: true });
      field?.scrollIntoView({ block: 'center' });
    }, 0);
  };
  const set = (i: number, patch: Partial<AskItem>) => onChange(items.with(i, { ...items[i], ...patch }));
  const more = FIELD_KEYS.filter((key) => !items.some((x) => x.key === key)).map(itemOf);
  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="mb-2 text-sm font-medium">{t('label')}</legend>
      {items.length ? (
        <ol className="space-y-2">
          {items.map((item, i) => {
            const name = item.label.trim() || t('nth', { n: i + 1 });
            return (
              <li key={i} className="flex items-start gap-2">
                <div className="flex min-w-0 flex-1 flex-wrap gap-2">
                  {item.key === 'custom' ? (
                    <Input id={`${id}-ask-${i}`} className="min-w-0 flex-1 basis-24" aria-label={t('name', { n: i + 1 })} maxLength={MAX_ASK_LABEL} value={item.label} placeholder={t('namePlaceholder')} onChange={(e) => set(i, { label: e.target.value })} />
                  ) : (
                    <span id={`${id}-ask-${i}`} className="flex min-h-10 min-w-0 flex-1 basis-24 items-center break-words text-sm font-medium">{item.label}</span>
                  )}
                  <Input className="min-w-0 flex-[3] basis-44" aria-label={t('how', { name })} maxLength={300} value={item.question} placeholder={t('questionPlaceholder')} onChange={(e) => set(i, { question: e.target.value })} />
                </div>
                <Button type="button" variant="ghost" size="icon" aria-label={t('remove', { name })} onClick={() => onChange(items.toSpliced(i, 1))}>
                  <X className="size-4" />
                </Button>
              </li>
            );
          })}
        </ol>
      ) : null}
      {items.length < MAX_ASKS ? (
        <div className="-mx-2 flex flex-wrap gap-x-1">
          {more.map((item) => (
            <Button key={item.key} type="button" variant="ghost" size="sm" onClick={() => add(item)}>
              <Plus aria-hidden />
              {item.label}
            </Button>
          ))}
          <Button type="button" variant="ghost" size="sm" onClick={() => add({ key: 'custom', label: '', question: '' })}>
            <Plus aria-hidden />
            {t('custom')}
          </Button>
        </div>
      ) : null}
      <p className="text-xs text-muted-foreground">{t('hint')}</p>
    </fieldset>
  );
}
