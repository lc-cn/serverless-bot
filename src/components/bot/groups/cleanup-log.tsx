'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Overlay } from '@/components/ui/overlay';
import { ErrorAlert } from '@/components/ui/page';
import { ShortTime } from '@/components/ui/short-time';
import { Switch } from '@/components/ui/switch';
import type { CleanupLog as Log, LogItem } from '@/lib/groups/cleanup-log';
import { badWord } from '@/lib/groups/rules';
import { findPosted, isAllowedHost, toSite } from '@/lib/groups/text';
import { getJson, reason } from '@/lib/http/get-json';
import { sendJson } from '@/lib/http/send-json';
import type { GroupCardProps } from './group-card';
import { useCommunityName } from './community-name';

const SHOWN = 3;
const REFRESH_MS = 15_000;
const REASONS = ['no_permission', 'is_admin', 'too_late', 'gone', 'needs_supergroup', 'too_fast'] as const;

/** 处理记录：做了什么、没做成是为什么；弄错了可以撤销，也可以把人移出群 */
export function CleanupLog({ bot, scope, settingsIn, communities, canEdit, reload, fresh }: Pick<GroupCardProps<'cleanup'>, 'bot' | 'scope' | 'settingsIn' | 'communities' | 'canEdit' | 'reload'> & { /** 变了就重新读一遍 */ fresh: number }) {
  const t = useTranslations('Groups.cleanup.log');
  const r = useTranslations('Groups.cleanup.rule');
  const nameOf = useCommunityName(bot.platform);
  const [log, setLog] = useState<Log | null>(null);
  const [error, setError] = useState('');
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<{ do: 'undo' | 'remove'; item: LogItem } | null>(null);
  const [trust, setTrust] = useState(false);
  const [allow, setAllow] = useState(false);
  const base = `/api/bots/${encodeURIComponent(bot.id)}/groups/cleanup/log`;

  /** 后发出的请求为准，先发后到的不能盖掉它 */
  const latest = useRef(0);
  const load = useCallback(
    async (before?: string) => {
      const mine = ++latest.current;
      const query = new URLSearchParams({ ...(scope ? { community: scope } : {}), ...(before ? { before } : {}) });
      try {
        const page = await getJson<Log>(`${base}?${query}`, t('failed'));
        if (mine !== latest.current) return;
        setLog((old) => (before && old ? { items: [...old.items, ...page.items], next: page.next } : page));
        setError('');
      } catch (e) {
        if (mine === latest.current) setError(reason(e, t('failed')));
      }
    },
    // t 在页面刷新时会变，不用再读一遍
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [base, scope],
  );
  const checked = JSON.stringify(communities.map((c) => [c.id, c.liveAt]));
  useEffect(() => void load(), [load, checked, fresh]);
  // 新的处理自己出现。翻看更早的时候不动，免得跳回开头
  useEffect(() => {
    if (all) return;
    const look = () => void (document.visibilityState === 'visible' && load());
    const timer = setInterval(look, REFRESH_MS);
    document.addEventListener('visibilitychange', look);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', look);
    };
  }, [all, load]);

  const why = (x: string) => t(`why.${REASONS.find((y) => y === x) ?? 'other'}`);
  const outcome = (x: LogItem) => {
    if (x.undoneAt) return t('undone');
    if (x.deleteResult === 'role_unknown') return t('unknownRole');
    const removed = x.muteResult === 'removed';
    if (x.trial) return removed ? t('both', { first: t('trial'), second: t('removed') }) : t('trial');
    if (x.deleteResult === null) return t('working');
    if (x.deleteResult === 'interrupted') return t('interrupted');
    const deleted = x.deleteResult === 'ok' ? t('deleted') : t('notDeleted', { why: why(x.deleteResult) });
    if (removed) return t('both', { first: deleted, second: t('removed') });
    return x.muteResult === null ? deleted : t('both', { first: deleted, second: x.muteResult === 'ok' ? t('muted') : t('notMuted', { why: why(x.muteResult) }) });
  };
  /** 因为哪个网站，放行了以后就不再拦 */
  const siteOf = ({ rule, excerpt, communityId }: LogItem) => {
    const link = rule === 'link' && excerpt ? findPosted(excerpt).find((x) => !isAllowedHost(x.host, settingsIn(communityId).sites)) : undefined;
    return link ? toSite(link.host) : null;
  };
  /** 因为哪个词，去掉了以后就不再拦 */
  const wordOf = ({ rule, excerpt, communityId }: LogItem) => (rule === 'word' && excerpt ? (badWord({ text: excerpt }, settingsIn(communityId).words) ?? null) : null);
  const who = (x: LogItem) => x.name || t('someone', { tail: x.userId.slice(-4) });
  const ask = (todo: 'undo' | 'remove', item: LogItem) => {
    setTrust(false);
    setAllow(false);
    setStep({ do: todo, item });
  };
  const run = async () => {
    if (!step) return;
    setBusy(true);
    const site = allow ? siteOf(step.item) : null;
    const word = allow ? wordOf(step.item) : null;
    const done = await sendJson<{ unmuted?: boolean | null }>(`${base}/${encodeURIComponent(step.item.id)}`, 'POST', step.do === 'undo' ? { do: 'undo', trust, ...(site ? { site } : {}), ...(word ? { word } : {}), here: Boolean(scope) } : { do: 'remove' }, t('failed'));
    setBusy(false);
    if (!done) return;
    if (step.do === 'remove') toast.success(t('removed'));
    else if (done.unmuted === false) toast.error(t('stillMuted'));
    else toast.success(t('undoneNow'));
    setStep(null);
    await Promise.all([load(), step.do === 'undo' && (site || word || trust) ? reload() : undefined]);
  };

  if (error && !log) return <ErrorAlert error={error} />;
  if (!log) return null;
  const items = all ? log.items : log.items.slice(0, SHOWN);
  const site = step ? siteOf(step.item) : null;
  const word = step ? wordOf(step.item) : null;
  return (
    <section className="space-y-2 border-t pt-4" aria-labelledby="cleanup-log">
      <h3 id="cleanup-log" className="text-sm font-medium">
        {t('title')}
      </h3>
      {items.length === 0 ? <p className="text-[13px] text-muted-foreground">{t('empty')}</p> : null}
      <ul className="divide-y">
        {items.map((x) => {
          const community = communities.find((c) => c.id === x.communityId);
          return (
            <li key={x.id} className="space-y-1 py-2.5 text-[13px]">
              <div className="flex items-baseline gap-2">
                <span className="min-w-0 truncate font-medium">{who(x)}</span>
                {!scope && community ? <span className="min-w-0 truncate text-muted-foreground">{nameOf(community)}</span> : null}
                <ShortTime value={x.at} className="ml-auto shrink-0 text-xs text-muted-foreground" />
              </div>
              <p className="line-clamp-3 whitespace-pre-wrap break-words">{x.excerpt ?? t('noText')}</p>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <p className="min-w-0 flex-1 basis-40 text-muted-foreground">{t('line', { rule: r(x.rule as 'link'), outcome: outcome(x) })}</p>
                {canEdit && !x.undoneAt ? (
                  <span className="flex gap-1">
                    <Button type="button" variant="ghost" size="sm" aria-label={t('undoNamed', { name: who(x) })} onClick={() => ask('undo', x)}>
                      {t('undo')}
                    </Button>
                    {x.muteResult === 'removed' ? null : (
                      <Button type="button" variant="ghost" size="sm" aria-label={t('removeNamed', { name: who(x) })} onClick={() => ask('remove', x)}>
                        {t('remove')}
                      </Button>
                    )}
                  </span>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {error ? <ErrorAlert error={error} /> : null}
      {!all && log.items.length > SHOWN ? (
        <Button type="button" variant="outline" size="sm" onClick={() => setAll(true)}>
          {t('more')}
        </Button>
      ) : all && log.next ? (
        <Button type="button" variant="outline" size="sm" onClick={() => void load(log.next!)}>
          {t('older')}
        </Button>
      ) : null}

      <Overlay isOpen={step !== null} onClose={() => setStep(null)} title={step ? t(step.do === 'undo' ? 'undoTitle' : 'removeTitle', { name: who(step.item) }) : ''}>
        {step ? (
          <div className="space-y-4 text-sm">
            <p>{t(step.do === 'remove' ? (bot.platform === 'telegram' ? 'removeTelegram' : 'removeText') : step.item.trial ? 'undoTrial' : 'undoText')}</p>
            {step.do === 'undo' ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-4">
                  <Label htmlFor="cleanup-trust">{t('trust')}</Label>
                  <Switch id="cleanup-trust" checked={trust} onCheckedChange={setTrust} />
                </div>
                {site || word ? (
                  <div className="flex items-center justify-between gap-4">
                    <Label htmlFor="cleanup-allow" className="min-w-0 break-all">
                      {site ? t(scope ? 'allowHere' : 'allow', { site }) : t(scope ? 'dropWordHere' : 'dropWord', { word: word! })}
                    </Label>
                    <Switch id="cleanup-allow" checked={allow} onCheckedChange={setAllow} />
                  </div>
                ) : null}
              </div>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" disabled={busy} onClick={() => setStep(null)}>
                {t('cancel')}
              </Button>
              <Button type="button" variant={step.do === 'remove' ? 'destructive' : 'default'} disabled={busy} onClick={() => void run()}>
                {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
                {t(step.do === 'undo' ? 'undoIt' : 'remove')}
              </Button>
            </div>
          </div>
        ) : null}
      </Overlay>
    </section>
  );
}
