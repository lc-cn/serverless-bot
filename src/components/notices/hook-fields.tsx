'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { looksPersonal } from '@/lib/notices/clean';
import { MAX_FIELDS, type ChosenField, type HookConfig } from '@/lib/notices/hook/config';
import { isExtra, readRaw, type Field } from '@/lib/notices/hook/fields';
import type { HookEvent } from './use-hook-events';

/** 名字里写着手机、证件这些的，值认不出来也算 */
const PERSONAL_NAME = /手机|电话|身份证|证件|护照|邮箱|微信|银行卡|地址|phone|mobile|e-?mail|passport|address/i;
const personalOf = (label: string, key: string, value: string) => looksPersonal(value) || PERSONAL_NAME.test(label) || PERSONAL_NAME.test(key);
/** 键本身就是中文的，直接当名字 */
const nameOf = (key: string) => (/\p{Script=Han}/u.test(key) ? key.split('.').at(-1)!.slice(0, 40) : '');

/** 照真的收到的一份，勾选要发哪几项，给每一项起名字 */
export function HookFieldsPicker({ config, events, onChange }: { config: HookConfig; events: readonly HookEvent[]; onChange: (fields: ChosenField[]) => void }) {
  const t = useTranslations('HookNotice.pick');
  const [shown, setShown] = useState<string | null>(null);
  const [custom, setCustom] = useState(false);
  const entries = events.flatMap((e) => {
    const raw = readRaw(e.raw);
    return raw ? [{ ...e, ...raw }] : [];
  });
  const at = Math.max(0, entries.findIndex((x) => x.id === shown));
  const entry = entries[at];
  const chosen = config.fields;
  if (!entry && !chosen.length) return null;

  // 认得出的直接就能发，想自己选的再打开
  if (entry?.known && config.app === 'other' && !chosen.length && !custom) {
    return (
      <p className="text-sm text-muted-foreground">
        {t('known')}{' '}
        <button type="button" className="font-medium text-brand underline underline-offset-4" onClick={() => setCustom(true)}>
          {t('custom')}
        </button>
      </p>
    );
  }

  const here = entry?.fields ?? [];
  const gone = chosen.filter((c) => !here.some((f) => f.key === c.key)).map(({ key }) => ({ key, value: '' }));
  const rows: Field[] = [...here, ...gone];
  const order = (list: ChosenField[]) => [...list].sort((a, b) => rows.findIndex((r) => r.key === a.key) - rows.findIndex((r) => r.key === b.key));
  const toggle = ({ key, value }: Field, on: boolean) => {
    const label = nameOf(key);
    onChange(on ? order([...chosen, { key, label, ...(personalOf(label, key, value) ? { personal: true } : {}) }]) : chosen.filter((c) => c.key !== key));
  };
  const rename = ({ key, value }: Field, label: string) =>
    onChange(chosen.map((c) => (c.key === key ? { key, label, ...(personalOf(label, key, value) || (!value && c.personal) ? { personal: true } : {}) } : c)));

  const row = (field: Field) => {
    const picked = chosen.find((c) => c.key === field.key);
    const personal = picked ? picked.personal : personalOf('', field.key, field.value);
    return (
      <li key={field.key} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
        <label className="flex min-h-8 min-w-0 flex-1 basis-48 cursor-pointer items-center gap-3 text-sm">
          <input type="checkbox" className="size-4 shrink-0 accent-primary" checked={Boolean(picked)} disabled={!picked && chosen.length >= MAX_FIELDS} onChange={(e) => toggle(field, e.target.checked)} />
          <span className="min-w-0">
            <span className="line-clamp-2 break-words">{field.value || <span className="text-muted-foreground">{t('blank')}</span>}</span>
            <span className="block break-all text-xs text-muted-foreground">
              {field.key}
              {personal ? ` · ${t('personal')}` : ''}
            </span>
          </span>
        </label>
        {picked ? <Input className="h-9 min-w-0 flex-1 basis-36" maxLength={40} value={picked.label} placeholder={t('name')} aria-label={t('nameOf', { value: field.value.slice(0, 20) || field.key })} onChange={(e) => rename(field, e.target.value)} /> : null}
      </li>
    );
  };
  const extra = rows.filter((f) => isExtra(f.key));

  return (
    <section className="space-y-2" aria-labelledby="hook-pick">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="hook-pick" className="text-sm font-medium">
          {t('title')}
        </h3>
        {entries.length > 1 ? (
          <Button type="button" variant="outline" size="sm" onClick={() => setShown(entries[(at + 1) % entries.length].id)}>
            {t('another', { at: at + 1, count: entries.length })}
          </Button>
        ) : null}
      </div>
      <p className="text-sm text-muted-foreground">{t('hint')}</p>
      <ul className="divide-y divide-border rounded-xl border border-border">{rows.filter((f) => !isExtra(f.key)).map(row)}</ul>
      {extra.length ? (
        <details className="rounded-xl border border-border">
          <summary className="cursor-pointer px-3 py-2 text-sm text-muted-foreground">{t('extra', { count: extra.length })}</summary>
          <ul className="divide-y divide-border border-t border-border">{extra.map(row)}</ul>
        </details>
      ) : null}
      <p className={chosen.length ? 'text-sm text-muted-foreground' : 'text-sm text-warning'}>{t(chosen.length ? 'save' : 'none')}</p>
    </section>
  );
}
