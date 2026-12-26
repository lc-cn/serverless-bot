'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2, Search } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useRouter } from '@/i18n/navigation';

type Filter = { q: string; bot: string; tag: string; show: string };
/** 下拉框里不能用空值 */
const ANY = '*';
const TYPING_MS = 350;

/** 条件写在网址里，刷新、后退都还在 */
export function CustomerFilters({ filter, bots, tags, count }: { filter: Filter; bots: { id: string; name: string }[]; tags: string[]; count: number }) {
  const t = useTranslations('Customers');
  const router = useRouter();
  const [pending, start] = useTransition();
  const [words, setWords] = useState(filter.q);
  const asked = useRef(filter.q);
  /** 最后一次选的条件，页面还没更新时接着选也不会丢 */
  const wanted = useRef(filter);
  const typing = useRef<ReturnType<typeof setTimeout>>(undefined);
  const go = (patch: Partial<Filter>) => {
    clearTimeout(typing.current);
    wanted.current = { ...wanted.current, q: words.trim(), ...patch };
    asked.current = wanted.current.q;
    const query = Object.fromEntries(Object.entries(wanted.current).filter(([, value]) => value));
    start(() => router.replace({ pathname: '/customers', query }, { scroll: false }));
  };
  const latest = useRef(go);
  latest.current = go;
  useEffect(() => {
    if (words.trim() === asked.current) return;
    typing.current = setTimeout(() => latest.current({}), TYPING_MS);
    return () => clearTimeout(typing.current);
  }, [words]);
  // 点“清除条件”或后退时，框里的字跟着变
  const { q, bot, tag, show } = filter;
  useEffect(() => {
    if (pending) return;
    wanted.current = { q, bot, tag, show };
    if (q === asked.current) return;
    asked.current = q;
    setWords(q);
  }, [q, bot, tag, show, pending]);

  const pick = (label: string, any: string, value: string, options: { value: string; label: string }[], onChange: (value: string) => void) => (
    <Select value={value || ANY} onValueChange={(next) => onChange(next === ANY ? '' : next)}>
      <SelectTrigger className="w-auto min-w-32 max-w-52" aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ANY}>{any}</SelectItem>
        {options.map((x) => (
          <SelectItem key={x.value} value={x.value}>
            {x.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative min-w-0 flex-1 basis-60 sm:max-w-80">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input type="search" className="pl-9" maxLength={100} value={words} placeholder={t('search')} aria-label={t('search')} onChange={(e) => setWords(e.target.value)} />
      </div>
      <Segmented
        label={t('show')}
        value={filter.show || 'all'}
        options={[
          { value: 'all', label: t('all') },
          { value: 'details', label: t('details') },
        ]}
        onChange={(show) => go({ show: show === 'all' ? '' : show })}
      />
      {bots.length > 1 ? pick(t('botFilter'), t('allBots'), filter.bot, bots.map((b) => ({ value: b.id, label: b.name })), (bot) => go({ bot, tag: '' })) : null}
      {tags.length > 0 || filter.tag ? pick(t('tagFilter'), t('allTags'), filter.tag, [...new Set([...(filter.tag ? [filter.tag] : []), ...tags])].map((x) => ({ value: x, label: x })), (tag) => go({ tag })) : null}
      <span className="flex items-center gap-1.5 text-sm tabular-nums text-muted-foreground sm:ml-auto" aria-live="polite">
        {pending ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
        {t('count', { count })}
      </span>
    </div>
  );
}
