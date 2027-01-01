'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ChevronRight, CircleAlert, CircleCheck, CircleHelp, CircleMinus, Hand } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { LocalTime } from '@/components/ui/local-time';
import { EmptyState, ErrorAlert, LoadingBlock } from '@/components/ui/page';
import { Segmented } from '@/components/ui/segmented';
import { getJson, reason } from '@/lib/http/get-json';
import type { RunLogEntry } from '@/lib/kv/run-log';
import { cn } from '@/lib/shared/utils';
import { FailureText } from './failure-notice';
import { usePoll } from './use-poll';

const POLL_MS = 10_000;
type Outcome = 'replied' | 'failed' | 'unsure' | 'unanswered' | 'manual';
const SHOWS = ['all', 'waiting', 'failed'] as const;
export type RunLogShow = (typeof SHOWS)[number];

const outcomeOf = ({ runs, handledBy, needs }: RunLogEntry): Outcome => {
  if (runs.some((r) => r.error)) return 'failed';
  if (handledBy === 'limited') return 'unanswered';
  if (needs === 'unsure') return 'unsure';
  if (handledBy === 'off' || handledBy === 'paused') return 'manual';
  return runs.length > 0 || handledBy === 'welcome' || handledBy === 'passed' || handledBy === 'optout' || handledBy === 'group' ? 'replied' : 'unanswered';
};
const LOOK = {
  replied: { icon: CircleCheck, className: 'text-success' },
  failed: { icon: CircleAlert, className: 'text-destructive' },
  unsure: { icon: CircleHelp, className: 'text-warning' },
  unanswered: { icon: CircleMinus, className: 'text-muted-foreground' },
  manual: { icon: Hand, className: 'text-warning' },
} as const;

/** 最近收到的消息，以及机器人有没有回复 */
export function RunLog({
  query,
  initialShow,
  waiting,
  active = true,
  onOpenChat,
}: {
  query: string;
  initialShow: RunLogShow;
  /** 还在等主人回的会话，写成 contact:编号 */
  waiting: readonly string[];
  /** 现在看得到；看不到时不用一直查 */
  active?: boolean;
  /** 打开这条消息所在的会话 */
  onOpenChat: (peer: NonNullable<RunLogEntry['peer']>) => void;
}) {
  const t = useTranslations('RunLog');
  const [entries, setEntries] = useState<RunLogEntry[] | null>(null);
  const [error, setError] = useState('');
  const [show, setShow] = useState<RunLogShow>(initialShow);

  const load = useCallback(
    async (quiet = false) => {
      try {
        const data = await getJson<{ logs: RunLogEntry[] }>(`/api/logs/events?${query}&limit=100`, t('loadFailed'));
        setEntries(data.logs);
        setError('');
      } catch (e) {
        if (!quiet) setError(reason(e, t('loadFailed')));
      }
    },
    [query, t],
  );
  useEffect(() => {
    if (active) void load();
  }, [active, load]);
  usePoll(load, POLL_MS, !active);

  /** 自动起的名称里有机器人名，这里不用再写一遍 */
  const shortName = (name: string) =>
    /：自动回复$|: auto reply$/.test(name) ? t('usual') : (/(?:：关键词|: keyword )[「"](.*)[」"]$/.exec(name)?.[1] ?? name);
  /** 机器人停着时来的，主人回过或说不用回了就算处理好了 */
  const isLeft = ({ peer }: RunLogEntry) => Boolean(peer && waiting.includes(`${peer.type}:${peer.id}`));
  /** 每个在等的会话只列最近一条，和“会话”里的数字一致 */
  const latest = new Set(waiting.map((key) => entries?.find(({ peer }) => peer && `${peer.type}:${peer.id}` === key)));
  // 进群、退群这样的事没人要它回，也没有内容可看
  const worth = (entry: RunLogEntry) => Boolean(entry.text) || entry.type !== 'notice' || outcomeOf(entry) !== 'unanswered';
  const list = entries?.filter((entry) => worth(entry) && (show === 'all' || (show === 'waiting' ? latest.has(entry) : outcomeOf(entry) === show)));

  return (
    <Card className="gap-0 p-0">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-3 pt-5">
        <div>
          <h2 className="text-base font-semibold">{t('title')}</h2>
          <p className="text-sm text-muted-foreground">{t('hint')}</p>
        </div>
        <Segmented label={t('show')} value={show} onChange={setShow} options={SHOWS.map((value) => ({ value, label: t(`shows.${value}`) }))} />
      </div>
      <div className="px-2 pb-3">
        {error ? <ErrorAlert error={error} onRetry={() => void load()} /> : null}
        {!list && !error ? (
          <div className="px-3">
            <LoadingBlock label={t('loading')} lines={5} />
          </div>
        ) : null}
        {list?.length === 0 ? <EmptyState compact illustration="logs" title={t(show === 'all' ? 'empty' : `emptyShow.${show}`)} /> : null}
        <ul>
          {list?.map((entry) => {
            const outcome = outcomeOf(entry);
            const { icon: Icon, className } = LOOK[outcome];
            const by = entry.handledBy === 'welcome' ? t('welcomeName') : entry.handledBy === 'optout' ? t('optOutName') : entry.handledBy === 'group' ? t('groupName') : entry.runs.map((run) => run.name).find(Boolean);
            const { peer } = entry;
            const said = (
              <>
                <Icon className={cn('mt-0.5 size-4 shrink-0', className)} aria-hidden />
                <span className="min-w-0 flex-1 space-y-0.5">
                  <span className="flex flex-wrap items-baseline justify-between gap-x-3 xl:justify-start">
                    <span className="min-w-0 truncate font-medium">{entry.senderName || entry.sender || t(entry.type === 'notice' ? 'notice' : 'someone')}</span>
                    <span className="text-xs tabular-nums text-muted-foreground">
                      <LocalTime value={entry.timestamp} />
                    </span>
                  </span>
                  {entry.text ? <span className="line-clamp-2 break-words">{entry.text}</span> : null}
                  <span className={cn('block text-[13px]', outcome === 'failed' ? 'text-destructive' : 'text-muted-foreground')}>
                    {entry.handledBy === 'limited'
                      ? t('limited')
                      : entry.handledBy === 'merged' && outcome === 'replied'
                        ? t('merged')
                      : outcome === 'replied' && entry.type === 'notice'
                        ? t('sent')
                      : outcome === 'replied' && (entry.needs === 'filled' || entry.needs === 'left' || entry.needs === 'human')
                        ? t(`needs.${entry.needs}`)
                      : outcome === 'replied' && by && !latest.has(entry)
                        ? t('repliedBy', { name: shortName(by) })
                        : outcome === 'replied' && peer && latest.has(entry)
                        ? t('outcome.waiting')
                        : t(outcome === 'unsure' && peer && !isLeft(entry) ? 'outcome.unsureDone' : outcome === 'manual' && !isLeft(entry) ? (peer?.type === 'group' ? 'outcome.stopped' : 'outcome.handled') : `outcome.${outcome}`)}
                  </span>
                </span>
              </>
            );
            const row = 'flex w-full items-start gap-3 rounded-xl px-3 py-2.5 text-left text-sm';
            return (
              <li key={`${entry.id}-${entry.timestamp}`}>
                {peer ? (
                  <button type="button" className={cn(row, 'hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring')} title={t('openChat')} onClick={() => onOpenChat(peer)}>
                    {said}
                    <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                  </button>
                ) : (
                  <div className={row}>{said}</div>
                )}
                {outcome === 'failed' ? (
                  <div className="pb-2 pl-10 pr-3">
                    <FailureText error={entry.runs.find((r) => r.error)!.error!} />
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      </div>
    </Card>
  );
}
