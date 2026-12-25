'use client';

import { useId, useState, type KeyboardEvent } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Copy, Loader2, Plus, RefreshCw, Sparkles, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ErrorAlert, LoadingBlock } from '@/components/ui/page';
import type { CustomerField } from '@/lib/customers/profile';
import { cn } from '@/lib/shared/utils';
import { PeerAvatar } from './peer-avatar';
import type { Customer } from './use-customer';

type Peer = Parameters<typeof PeerAvatar>[0]['peer'] & { nick: string };

/** 一直显示这两项，其余填了才显示 */
const ALWAYS = ['callName', 'phone'] as const;
const OTHERS = ['email', 'address', 'birthday'] as const;
type Known = (typeof ALWAYS)[number] | (typeof OTHERS)[number];
const isKnown = (key: string): key is Known => [...ALWAYS, ...OTHERS].some((x) => x === key);

const quiet =
  'w-full rounded-lg border border-transparent bg-transparent px-2 py-1.5 text-sm outline-none placeholder:text-muted-foreground hover:border-input focus:border-ring disabled:hover:border-transparent pointer-coarse:text-base';

/** 点一下就能改，离开时存 */
function Inline({ value, label, placeholder, maxLength, className, autoFocus, disabled, onSave }: { value: string; label: string; placeholder: string; maxLength: number; className?: string; autoFocus?: boolean; disabled: boolean; onSave: (value: string) => void }) {
  return (
    <input
      // 别处改了就换成新的
      key={value}
      defaultValue={value}
      aria-label={label}
      placeholder={disabled ? '—' : placeholder}
      maxLength={maxLength}
      autoFocus={autoFocus}
      disabled={disabled}
      className={cn(quiet, className)}
      onBlur={(e) => e.target.value.trim() !== value && onSave(e.target.value.trim())}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') {
          e.stopPropagation();
          e.currentTarget.value = value;
          e.currentTarget.blur();
        }
      }}
    />
  );
}

function Section({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="space-y-1.5 border-t border-border px-4 py-3">
      <div className="flex min-h-9 items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

/** 会话右边的客户资料。备注名、标签和备注只有主人看得到 */
export function CustomerPanel({
  peer,
  customer,
  found,
  canEdit,
  canAskAi,
}: {
  peer: Peer;
  customer: Customer;
  /** 聊天里提到、还没存的电话或邮箱 */
  found: { key: 'phone' | 'email'; value: string } | null;
  canEdit: boolean;
  canAskAi: boolean;
}) {
  const t = useTranslations('Customer');
  const locale = useLocale();
  const id = useId();
  const [adding, setAdding] = useState<'choose' | Known | 'custom' | null>(null);
  const [customName, setCustomName] = useState('');
  const [summing, setSumming] = useState(false);
  const { info, failed, load, save, summarize } = customer;
  if (!info) return failed ? <div className="p-4"><ErrorAlert error={t('loadFailed')} onRetry={() => void load()} /></div> : <div className="p-4"><LoadingBlock label={t('loading')} lines={6} /></div>;

  const { profile, knownTags, visits } = info;
  const date = (at: number) => new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', ...(new Date(at).getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) }).format(at);
  const labelOf = (field: Pick<CustomerField, 'key' | 'label'>) => (isKnown(field.key) ? t(`field.${field.key}`) : field.label || field.key.replace(/^custom:/, ''));
  const saveField = (key: string, label: string, value: string, source: 'owner' | 'ai' = 'owner') => save({ field: { key, label, value, source } });
  const rows: Pick<CustomerField, 'key' | 'label' | 'value'>[] = [
    ...ALWAYS.map((key) => profile.fields.find((f) => f.key === key) ?? { key, label: '', value: '' }),
    ...profile.fields.filter((f) => !ALWAYS.some((key) => key === f.key)),
    ...(adding && isKnown(adding) && !profile.fields.some((f) => f.key === adding) ? [{ key: adding, label: '', value: '' }] : []),
  ];
  const tagIdeas = knownTags.filter((x) => !profile.tags.includes(x)).slice(0, 4);
  const before = visits.slice(0, -1).slice(-5).toReversed();
  const addTag = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    e.preventDefault();
    const input = e.currentTarget;
    const tag = input.value.trim();
    if (!tag) return;
    input.value = '';
    void save({ addTag: tag });
  };

  return (
    <div className="pb-4 text-sm">
      <div className="flex items-center gap-3 p-4">
        <PeerAvatar peer={peer} className="size-12 text-base" />
        <div className="min-w-0 flex-1">
          <Inline
            value={profile.remark}
            label={t('remark')}
            placeholder={t('remarkPlaceholder', { name: peer.nick || peer.name })}
            maxLength={40}
            disabled={!canEdit}
            className="-ml-2 text-base font-semibold"
            onSave={(remark) => void save({ remark })}
          />
          <p className="truncate text-xs text-muted-foreground">
            {[profile.remark && peer.nick, visits.length > 1 ? t('visits', { count: visits.length, date: date(visits[0].at) }) : t('firstVisit')].filter(Boolean).join(' · ')}
          </p>
        </div>
      </div>

      {canAskAi || profile.summary ? (
        <Section
          title={t('summary')}
          action={
            canEdit && canAskAi && profile.summary ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="-mr-2 font-normal text-muted-foreground"
                disabled={summing}
                onClick={async () => {
                  setSumming(true);
                  await summarize();
                  setSumming(false);
                }}
              >
                {summing ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />}
                {t('summaryAgain')}
              </Button>
            ) : null
          }
        >
          {profile.summary ? (
            <>
              <p className="whitespace-pre-wrap break-words">{profile.summary}</p>
              <p className="text-xs text-muted-foreground">{t('summaryAt', { time: new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(profile.summaryAt) })}</p>
            </>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={summing || !canEdit}
              onClick={async () => {
                setSumming(true);
                await summarize();
                setSumming(false);
              }}
            >
              {summing ? <Loader2 className="animate-spin" aria-hidden /> : <Sparkles aria-hidden />}
              {t('summarize')}
            </Button>
          )}
        </Section>
      ) : null}

      <Section title={t('tags')}>
        <div className="flex flex-wrap items-center gap-1.5">
          {profile.tags.map((tag) => (
            <span key={tag} className="inline-flex items-center rounded-full bg-primary-soft pl-2.5 text-[13px] leading-7 text-brand">
              {tag}
              {canEdit ? (
                <button type="button" className="flex size-7 items-center justify-center rounded-full hover:bg-muted" aria-label={t('removeTag', { tag })} onClick={() => void save({ removeTag: tag })}>
                  <X className="size-3" aria-hidden />
                </button>
              ) : (
                <span className="w-2.5" />
              )}
            </span>
          ))}
          {canEdit
            ? tagIdeas.map((tag) => (
                <button key={tag} type="button" className="rounded-full border border-dashed border-input px-2.5 text-[13px] leading-7 text-muted-foreground hover:bg-muted hover:text-foreground" onClick={() => void save({ addTag: tag })}>
                  + {tag}
                </button>
              ))
            : null}
          {canEdit ? (
            <input
              maxLength={20}
              enterKeyHint="done"
              aria-label={t('addTag')}
              placeholder={t('addTag')}
              className="h-7 w-36 rounded-full border border-input bg-transparent px-2.5 text-[13px] outline-none placeholder:text-muted-foreground focus:border-ring pointer-coarse:h-9 pointer-coarse:text-base"
              onKeyDown={addTag}
              onBlur={(e) => {
                const tag = e.target.value.trim();
                e.target.value = '';
                if (tag) void save({ addTag: tag });
              }}
            />
          ) : profile.tags.length === 0 ? (
            <span className="text-muted-foreground">—</span>
          ) : null}
        </div>
      </Section>

      <Section
        title={t('details')}
        action={
          canEdit ? (
            <Button type="button" variant="ghost" size="sm" className="-mr-2 font-normal text-muted-foreground" aria-expanded={adding === 'choose'} onClick={() => setAdding(adding === 'choose' ? null : 'choose')}>
              <Plus aria-hidden />
              {t('addField')}
            </Button>
          ) : null
        }
      >
        {found && canEdit ? (
          <div className="flex flex-wrap items-center gap-1 rounded-lg bg-primary-soft py-1 pl-3 pr-1 text-[13px]">
            <p className="min-w-28 flex-1 py-1">
              {t(`found.${found.key}`)} <span className="inline-block break-all font-medium">{found.value}</span>
            </p>
            <Button type="button" variant="outline" size="sm" onClick={() => void saveField(found.key, '', found.value, 'ai')}>
              {t('keep')}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => void save({ ignore: found.value })}>
              {t('ignore')}
            </Button>
          </div>
        ) : null}
        {adding === 'choose' ? (
          <div className="flex flex-wrap gap-1.5 py-1">
            {OTHERS.filter((key) => !profile.fields.some((f) => f.key === key)).map((key) => (
              <Button key={key} type="button" variant="outline" size="sm" onClick={() => setAdding(key)}>
                {t(`field.${key}`)}
              </Button>
            ))}
            <Button type="button" variant="outline" size="sm" onClick={() => setAdding('custom')}>
              {t('customField')}
            </Button>
          </div>
        ) : null}
        <dl>
          {rows.map((field) => (
            <div key={field.key} className="grid grid-cols-[5rem_minmax(0,1fr)] items-center gap-1">
              <dt className="truncate text-[13px] text-muted-foreground" title={labelOf(field)}>
                {labelOf(field)}
              </dt>
              <dd>
                <Inline
                  value={field.value}
                  label={labelOf(field)}
                  placeholder={t(field.key === 'callName' ? 'callNamePlaceholder' : 'fieldPlaceholder')}
                  maxLength={300}
                  disabled={!canEdit}
                  autoFocus={adding === field.key}
                  onSave={(value) => {
                    setAdding(null);
                    void saveField(field.key, field.label, value);
                  }}
                />
              </dd>
            </div>
          ))}
        </dl>
        {adding === 'custom' ? (
          <form
            className="flex items-center gap-1"
            onSubmit={async (e) => {
              e.preventDefault();
              const label = customName.trim();
              const value = String(new FormData(e.currentTarget).get('value') ?? '').trim();
              if (!label || !value) return;
              if (await saveField(`custom:${label}`, label, value)) {
                setCustomName('');
                setAdding(null);
              }
            }}
          >
            <input autoFocus maxLength={20} value={customName} aria-label={t('customName')} placeholder={t('customName')} className={cn(quiet, 'w-24 shrink-0 border-input')} onChange={(e) => setCustomName(e.target.value)} />
            <input name="value" maxLength={300} aria-label={t('customValue')} placeholder={t('customValue')} className={cn(quiet, 'min-w-0 border-input')} />
            <Button type="submit" size="sm" variant="outline">
              {t('keep')}
            </Button>
          </form>
        ) : null}
      </Section>

      <Section title={t('note')}>
        <textarea
          key={profile.note}
          id={`${id}-note`}
          defaultValue={profile.note}
          rows={3}
          maxLength={2000}
          disabled={!canEdit}
          aria-label={t('note')}
          placeholder={t('notePlaceholder')}
          className={cn(quiet, '-mx-2 w-[calc(100%+1rem)] resize-y')}
          onBlur={(e) => e.target.value.trim() !== profile.note && void save({ note: e.target.value.trim() })}
        />
      </Section>

      {before.length > 0 ? (
        <Section title={t('before')}>
          <ul className="space-y-1.5">
            {before.map((x) => (
              <li key={x.at} className="flex gap-3 text-[13px]">
                <time className="w-16 shrink-0 text-muted-foreground">{date(x.at)}</time>
                <span className="line-clamp-2 min-w-0 break-words">{x.text}</span>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      <div className="border-t border-border px-4 pt-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-ml-2 font-normal text-muted-foreground"
          title={peer.id}
          onClick={() =>
            void navigator.clipboard.writeText(peer.id).then(
              () => toast.success(t('idCopied'), { description: peer.id }),
              () => toast.info(peer.id),
            )
          }
        >
          <Copy aria-hidden />
          {t('copyId')}
        </Button>
      </div>
    </div>
  );
}
