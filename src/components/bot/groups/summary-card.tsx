'use client';

import { useCallback, useEffect, useId, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ScrollText, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LocalTime } from '@/components/ui/local-time';
import { Overlay } from '@/components/ui/overlay';
import { Segmented } from '@/components/ui/segmented';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Link } from '@/i18n/navigation';
import { noticeText, seenByOthers, SUMMARY_MAX_DAYS, SUMMARY_MAX_PLACES, type SummaryReport, type SummarySettings } from '@/lib/groups/summary-settings';
import { getJson } from '@/lib/http/get-json';
import { localTimeZone } from '@/lib/shared/time-zone';
import { useCommunityName } from './community-name';
import { GroupCard, type GroupCardProps } from './group-card';

const KEEP = [7, 14, SUMMARY_MAX_DAYS];
/** 说明还没发出去时，隔这么久看一次好了没有 */
const LOOK_AGAIN_MS = 20_000;

/** 群聊总结：打开前先让主人看到会在群里说什么 */
export function SummaryCard(props: GroupCardProps<'summary'>) {
  const { bot, settings, save } = props;
  const t = useTranslations('Groups.summary');
  const zh = useLocale().startsWith('zh');
  const [asking, setAsking] = useState<((ok: boolean) => void) | null>(null);
  const [busy, setBusy] = useState(false);

  const change = (patch: Partial<SummarySettings>) =>
    patch.enabled ? new Promise<boolean>((resolve) => setAsking(() => resolve)) : save(patch);
  const answer = async (ok: boolean) => {
    setBusy(true);
    asking?.(ok && (await save({ enabled: true, timezone: localTimeZone() })));
    setBusy(false);
    setAsking(null);
  };

  return (
    <>
      <GroupCard card="summary" icon={ScrollText} {...props} save={change}>
        <Details {...props} />
      </GroupCard>
      {asking ? (
        <Overlay isOpen onClose={() => void answer(false)} title={t('confirm.title')}>
          <div className="space-y-4">
            <p className="text-sm">{t(bot.platform === 'discord' ? 'confirm.textDiscord' : 'confirm.text')}</p>
            <p className="rounded-lg bg-muted px-3 py-2 text-sm">{noticeText(settings, zh)}</p>
            <p className="text-sm text-muted-foreground">{t('confirm.cost', { count: settings.keepDays })}</p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" disabled={busy} onClick={() => void answer(false)}>
                {t('confirm.cancel')}
              </Button>
              <Button type="button" disabled={busy} onClick={() => void answer(true)}>
                {t('confirm.ok')}
              </Button>
            </div>
          </div>
        </Overlay>
      ) : null}
    </>
  );
}

function Warning({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2 rounded-lg bg-warning-soft px-3 py-2 text-[13px]" role="status">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
      <div className="min-w-0 flex-1 space-y-2 break-words">{children}</div>
    </div>
  );
}

function Details({ bot, scope, settings, communities, notify, canEdit, busy, save }: GroupCardProps<'summary'>) {
  const t = useTranslations('Groups.summary');
  const id = useId();
  const nameOf = useCommunityName(bot.platform);
  const discord = bot.platform === 'discord';
  const [report, setReport] = useState<SummaryReport | null>(null);
  const [failed, setFailed] = useState(false);
  const [reading, setReading] = useState(false);
  const [time, setTime] = useState(settings.time);
  useEffect(() => setTime(settings.time), [settings.time]);
  const saveTime = () => void save({ time, timezone: localTimeZone() });

  const load = useCallback(async () => {
    try {
      setReport(await getJson<SummaryReport>(`/api/bots/${encodeURIComponent(bot.id)}/groups/summary`, ''));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [bot.id]);
  const chosen = settings.channels.join();
  useEffect(() => void load(), [load, chosen, communities.length]);

  const mine = new Set(communities.map((c) => c.id));
  const places = (report?.places ?? []).filter((p) => mine.has(p.communityId));
  const recent = (report?.recent ?? []).filter((x) => mine.has(x.communityId));
  const starting = places.some((p) => p.since === null);
  useEffect(() => {
    if (!starting) return;
    const timer = setInterval(() => void load(), LOOK_AGAIN_MS);
    return () => clearInterval(timer);
  }, [starting, load]);

  const placeName = (x: { id: string; communityId: string }) => {
    const community = communities.find((c) => c.id === x.communityId);
    const channel = community?.channels.find((c) => c.id === x.id)?.name;
    const name = community ? nameOf(community) : x.communityId;
    return channel ? `${name} #${channel}` : name;
  };
  const stuck = places.find((p) => p.since === null && p.tried);
  const last = places.filter((p) => p.at && p.outcome).sort((a, b) => b.at! - a.at!)[0];
  const trouble = places.find((p) => p.at === last?.at && p.outcome && !['sent', 'quiet'].includes(p.outcome))?.outcome;
  const zone = settings.timezone;
  const others = seenByOthers(notify);
  const unconfirmed = settings.to === 'owner' && others !== '' && others !== settings.seenOk;
  const picked = new Set(settings.channels);
  const servers = communities.filter((c) => c.channels.length);
  const pickable = servers.flatMap((c) => c.channels);

  return (
    <div className="space-y-5">
      {failed ? <Warning>{t('loadFailed')}</Warning> : null}
      {report && !report.ai ? (
        <Warning>
          <p>{t('noAi')}</p>
          <Link href={`/adapter/${bot.platform}/${bot.id}?tab=reply`} className="font-medium text-brand underline underline-offset-4">
            {t('addAi')}
          </Link>
        </Warning>
      ) : null}

      {discord ? (
        <fieldset className="min-w-0 space-y-2" disabled={!canEdit || busy}>
          <legend className="text-sm font-medium">{t('channels')}</legend>
          <p className="text-xs text-muted-foreground">{t(pickable.length ? 'channelsHint' : 'noChannels')}</p>
          {pickable.length ? (
            <div className="max-h-64 space-y-3 overflow-y-auto rounded-lg border p-3">
              {servers.map((c) => (
                <div key={c.id} className="space-y-1">
                  {scope ? null : <p className="break-words text-xs font-medium text-muted-foreground">{nameOf(c)}</p>}
                  {c.channels.map((x) => (
                    <label key={x.id} className="flex min-h-9 cursor-pointer items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="size-4 shrink-0 accent-primary"
                        checked={picked.has(x.id)}
                        onChange={(e) => void save({ channels: e.target.checked ? [...settings.channels, x.id] : settings.channels.filter((y) => y !== x.id) })}
                      />
                      <span className="min-w-0 truncate">#{x.name}</span>
                    </label>
                  ))}
                </div>
              ))}
            </div>
          ) : null}
          {pickable.length && !pickable.some((x) => picked.has(x.id)) ? <p className="text-[13px] font-medium">{t('pick')}</p> : null}
        </fieldset>
      ) : null}

      <div className="flex flex-wrap gap-x-8 gap-y-5">
        <div className="space-y-2">
          <Label htmlFor={`${id}time`}>{t('time')}</Label>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              id={`${id}time`}
              type="time"
              className="w-32"
              value={time}
              disabled={!canEdit || busy}
              onChange={(e) => setTime(e.target.value)}
              // 输入到一半的不存
              onBlur={() => (time && time !== settings.time ? saveTime() : setTime(settings.time))}
            />
            {time && time !== settings.time ? (
              <>
                <Button type="button" size="sm" disabled={!canEdit || busy} onClick={saveTime}>
                  {t('saveTime')}
                </Button>
                <span className="text-xs text-muted-foreground" role="status">{t('timeUnsaved')}</span>
              </>
            ) : null}
          </div>
          {zone && zone !== localTimeZone() ? <p className="text-xs text-muted-foreground">{t('zone', { zone })}</p> : null}
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${id}keep`}>{t('keep')}</Label>
          <Select value={String(settings.keepDays)} disabled={!canEdit || busy} onValueChange={(x) => void save({ keepDays: Number(x) })}>
            <SelectTrigger id={`${id}keep`} className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {[...new Set([...KEEP, settings.keepDays])].sort((a, b) => a - b).map((count) => (
                <SelectItem key={count} value={String(count)}>
                  {t('days', { count })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <p className="-mt-3 text-xs text-muted-foreground">{t('keepHint')}</p>

      <div className="space-y-2">
        <p className="text-sm font-medium" aria-hidden>
          {t('to')}
        </p>
        <Segmented
          label={t('to')}
          value={settings.to}
          options={(['owner', 'group'] as const).map((x) => ({ value: x, label: t(`ways.${x}`), disabled: !canEdit || busy }))}
          onChange={(to) => void save({ to })}
        />
        <p className="text-xs text-muted-foreground">{t(settings.to === 'owner' ? 'ownerHint' : discord ? 'groupHintDiscord' : 'groupHint')}</p>
        {unconfirmed ? (
          <Warning>
            <p>{t('others')}</p>
            {canEdit ? (
              <Button type="button" size="sm" disabled={busy} onClick={() => void save({ seenOk: others })}>
                {t('othersOk')}
              </Button>
            ) : null}
          </Warning>
        ) : null}
      </div>

      <p className="text-xs text-muted-foreground">{t('again')}</p>

      {stuck ? <Warning>{t('status.blocked', { name: placeName(stuck) })}</Warning> : null}
      {trouble ? <Warning>{t(`status.${trouble}`)}</Warning> : null}
      {places.length && !trouble && !stuck ? (
        <p className="text-sm text-muted-foreground">
          {starting ? t('status.starting') : last ? t.rich(`status.${last.outcome as 'sent'}`, { time: () => <LocalTime value={last.at!} /> }) : t('status.next')}
        </p>
      ) : null}
      {places.length >= SUMMARY_MAX_PLACES ? <p className="text-sm text-muted-foreground">{t('limit', { count: SUMMARY_MAX_PLACES })}</p> : null}

      {recent.length ? (
        <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => setReading(true)}>
          {t('recent')}
        </Button>
      ) : null}
      {reading ? (
        <Overlay isOpen onClose={() => setReading(false)} title={t('recentTitle')}>
          <div className="space-y-5">
            <p className="text-xs text-muted-foreground">{t('byAi')}</p>
            {recent.map((x) => (
              <article key={`${x.id}${x.at}`} className="space-y-1 border-t pt-4">
                <h3 className="break-words text-sm font-medium">{placeName(x)}</h3>
                <p className="text-xs text-muted-foreground">
                  {t.rich('until', { time: () => <LocalTime value={x.at} /> })}
                </p>
                <p className="whitespace-pre-wrap break-words text-sm">{x.text}</p>
              </article>
            ))}
          </div>
        </Overlay>
      ) : null}
    </div>
  );
}
