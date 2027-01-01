'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Check, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { errorText } from '@/lib/http/api-wire-error';
import { FEED_DEFAULTS, LISTS_READY, type FeedChoice, type FeedPreview } from '@/lib/notices/feed/config';
import { cn } from '@/lib/shared/utils';
import type { SourceFormProps } from './source-form';

type Problem = { error: string; suggest?: FeedPreview['suggest'] };

/** 贴一个网址，看一下找到了什么，确认以后才能保存 */
export function FeedForm({ value, onChange, onName }: SourceFormProps<'feed'>) {
  const t = useTranslations('FeedNotice');
  const [url, setUrl] = useState(value.url);
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<FeedPreview | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const input = useRef<HTMLInputElement>(null);
  /** 网址改了以后，还在路上的结果不要 */
  const turn = useRef(0);
  const ready = Boolean(value.source);

  useEffect(() => {
    input.current?.setCustomValidity(ready ? '' : t(found?.lists ? 'needPick' : 'needLook'));
  }, [ready, found, t]);

  const edit = (next: string) => {
    turn.current++;
    setUrl(next);
    setBusy(false);
    setFound(null);
    setProblem(null);
    if (ready) onChange(FEED_DEFAULTS);
  };

  const look = async (address: string) => {
    if (!address.trim()) return void input.current?.focus();
    edit(address);
    // 推荐的那几个按钮点了就没了，焦点要有地方去
    if (address !== url) input.current?.focus();
    const mine = turn.current;
    setBusy(true);
    const res = await fetch('/api/notices/feed-preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: address }) }).catch(() => null);
    const data = await res?.json().catch(() => null);
    if (mine !== turn.current) return;
    setBusy(false);
    if (!res?.ok || !data) return setProblem({ error: errorText(data, t('failed')), suggest: data?.suggest });
    const preview = data as FeedPreview;
    setFound(preview);
    const name = preview.feed?.config.source.endsWith('/releases.atom') ? t('nameGithub', { repo: preview.name }) : preview.name;
    if (name) onName?.(Array.from(name).slice(0, 60).join(''));
    if (preview.feed) onChange(preview.feed.config);
  };

  const titles = ({ items }: FeedChoice) => (
    <ul className="list-disc space-y-1 pl-5 text-sm">
      {items.map((x, i) => (
        <li key={i} className="break-words">
          {x.title}
        </li>
      ))}
    </ul>
  );
  const suggest = found?.suggest ?? problem?.suggest;
  const isPicked = (x: FeedChoice) => value.list?.key === x.config.list?.key && value.list?.index === x.config.list?.index;

  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <Label htmlFor="feed-url">{t('url')}</Label>
        <div className="flex gap-2">
          <Input
            id="feed-url"
            ref={input}
            required
            maxLength={500}
            inputMode="url"
            autoComplete="off"
            value={url}
            placeholder={t(LISTS_READY ? 'placeholderLists' : 'placeholder')}
            aria-describedby="feed-hint"
            onChange={(e) => edit(e.target.value)}
            onKeyDown={(e) => {
              // 回车是看一下，不是保存
              if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
              e.preventDefault();
              void look(url);
            }}
          />
          <Button type="button" variant={ready ? 'outline' : 'default'} disabled={busy || !url.trim()} onClick={() => void look(url)}>
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {t(busy ? 'looking' : ready ? 'again' : 'look')}
          </Button>
        </div>
        <p id="feed-hint" className="text-xs text-muted-foreground">
          {t('hint')}
        </p>
      </div>

      <div aria-live="polite" className="space-y-3">
        {problem ? <p className="text-sm text-destructive">{problem.error}</p> : null}
        {found?.feed ? (
          <div className="space-y-2 rounded-xl border border-border bg-muted p-3">
            <p className="text-sm font-medium">{t(found.feed.count ? 'found' : 'empty')}</p>
            {titles(found.feed)}
          </div>
        ) : null}
        {found?.home ? <p className="text-sm text-warning">{t('home')}</p> : null}
        {found?.lists ? (
          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-medium">{t('pick')}</legend>
            {found.lists.map((x, i) => (
              <label key={i} className={cn('relative block cursor-pointer space-y-2 rounded-xl border p-3 transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring', isPicked(x) ? 'border-primary bg-primary-soft' : 'border-border hover:border-primary-line')}>
                <input type="radio" name="feed-list" checked={isPicked(x)} onChange={() => onChange(x.config)} className="sr-only" />
                {titles(x)}
                <span className="flex items-center gap-2 text-xs text-muted-foreground">
                  {t('count', { count: x.count })}
                  <span className={cn('inline-flex items-center gap-1 font-medium text-brand', isPicked(x) ? '' : 'invisible')}>
                    <Check className="size-3.5" aria-hidden />
                    {t('yes')}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
        ) : null}
        {found && ready ? <p className="text-xs text-muted-foreground">{t('every', { minutes: found.everyMinutes })}</p> : null}
        {suggest?.length ? (
          <div className="space-y-2">
            <p className="text-sm">{t('suggest')}</p>
            <div className="flex flex-wrap gap-2">
              {suggest.map((x) => (
                <Button key={x.url} type="button" variant="outline" size="sm" onClick={() => void look(x.url)}>
                  {x.title}
                </Button>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
