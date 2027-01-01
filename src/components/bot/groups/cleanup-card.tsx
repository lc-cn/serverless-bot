'use client';

import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ChevronDown, Plus, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { splitWords } from '@/lib/bots/match-words';
import { MUTE_CHOICES, type CleanupSettings } from '@/lib/groups/cleanup-settings';
import { toSite } from '@/lib/groups/text';
import { sendJson } from '@/lib/http/send-json';
import { cn } from '@/lib/shared/utils';
import { ChipList } from './chip-list';
import { CleanupLog } from './cleanup-log';
import { CleanupTrial } from './cleanup-trial';
import { GroupCard, type GroupCardProps } from './group-card';
import { TrustedPeople } from './trusted-people';

const MAX_WORD = 50;

function Rule({ title, hint, on, disabled, onChange, children }: { title: string; hint: string; on: boolean; disabled: boolean; onChange: (on: boolean) => void; children?: React.ReactNode }) {
  const id = useId();
  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 space-y-0.5">
          <Label htmlFor={id}>{title}</Label>
          <p className="text-xs text-muted-foreground">{hint}</p>
        </div>
        <Switch id={id} checked={on} disabled={disabled} onCheckedChange={onChange} />
      </div>
      {on ? children : null}
    </div>
  );
}

/** 清理违规：查哪几样、试运行到正式开始、处理记录 */
export function CleanupCard(props: GroupCardProps<'cleanup'>) {
  const t = useTranslations('Groups.cleanup');
  const { bot, scope, settings, communities, canEdit, busy, save, reload } = props;
  const [more, setMore] = useState(false);
  const [working, setWorking] = useState(false);
  /** 重新检查过几次，处理记录跟着更新 */
  const [fresh, setFresh] = useState(0);
  const moreId = useId();
  const locked = !canEdit || busy;
  const change = (patch: Partial<CleanupSettings>) => void save(patch);
  /** 信任的人是每个群自己的：选了一个群，或者只有一个群时才能设 */
  const only = scope || (communities.length === 1 ? communities[0].id : '');
  /** 群里最常见的广告词，还没加的那些 */
  const common = splitWords(t('commonWords')).filter((x) => !settings.words.includes(x));
  const live = communities.filter((c) => c.liveAt !== null);
  const backToTrial = async () => {
    setWorking(true);
    if (await sendJson(`/api/bots/${encodeURIComponent(bot.id)}/groups/cleanup/live`, 'PUT', { communityIds: live.map((c) => c.id), live: false }, t('startFailed'))) await reload();
    setWorking(false);
  };
  return (
    <GroupCard card="cleanup" icon={ShieldCheck} {...props} recheck={() => props.recheck().then(() => setFresh((x) => x + 1))}>
      <CleanupTrial {...props} />
      <div className="space-y-5">
        <Rule title={t('links')} hint={t('linksHint')} on={settings.links} disabled={locked} onChange={(links) => change({ links })}>
          <ChipList
            label={t('sites')}
            placeholder="example.com"
            addLabel={t('add')}
            removeLabel={(name) => t('drop', { name })}
            values={settings.sites}
            max={200}
            disabled={locked}
            parse={(text) => {
              const sites = text.split(/[\s,，、;；]+/).filter(Boolean).map(toSite);
              return sites.every((x) => x !== null) ? sites : { error: t('badSite') };
            }}
            onChange={(sites) => save({ sites })}
          />
        </Rule>
        <ChipList
          label={t('words')}
          placeholder={t('wordsPlaceholder')}
          addLabel={t('add')}
          removeLabel={(name) => t('drop', { name })}
          values={settings.words}
          max={500}
          disabled={locked}
          parse={(text) => {
            const words = splitWords(text);
            return words.every((x) => x.length <= MAX_WORD) ? words : { error: t('longWord', { max: MAX_WORD }) };
          }}
          onChange={(words) => save({ words })}
        />
        {common.length && !locked ? (
          <Button type="button" variant="outline" size="sm" className="h-auto min-h-8 w-fit max-w-full whitespace-normal text-left" onClick={() => change({ words: [...settings.words, ...common].slice(0, 500) })}>
            <Plus aria-hidden />
            {t('common', { words: common.slice(0, 3).join(t('comma')) })}
          </Button>
        ) : null}
        <Rule title={t('flood')} hint={t('floodHint')} on={settings.flood} disabled={locked} onChange={(flood) => change({ flood })} />
        <Rule title={t('newcomers')} hint={t('newcomersHint')} on={settings.newcomers} disabled={locked} onChange={(newcomers) => change({ newcomers })} />
      </div>
      <div className="space-y-4">
        <button type="button" className="flex min-h-9 items-center gap-1 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-11" aria-expanded={more} aria-controls={moreId} onClick={() => setMore(!more)}>
          {t('more')}
          <ChevronDown className={cn('size-4 transition-transform', more && 'rotate-180')} aria-hidden />
        </button>
        {more ? (
          <div id={moreId} className="space-y-5">
            <div className="space-y-2">
              <p className="text-sm font-medium">{t('levels')}</p>
              <p className="text-xs text-muted-foreground">{t('levelsHint')}</p>
              {(['mute1', 'mute2', 'mute3'] as const).map((key) => (
                <div key={key} className="flex items-center justify-between gap-3 text-sm">
                  <span id={`${moreId}-${key}`}>{t(key)}</span>
                  <Select value={String(settings[key])} disabled={locked} onValueChange={(x) => change({ [key]: Number(x) })}>
                    <SelectTrigger className="w-44 min-w-0" aria-labelledby={`${moreId}-${key}`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {MUTE_CHOICES.map((x) => (
                        <SelectItem key={x} value={String(x)}>
                          {t(`mutes.${x}`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ))}
            </div>
            {only ? <TrustedPeople botId={bot.id} communityId={only} canEdit={canEdit} /> : communities.length ? <p className="text-xs text-muted-foreground">{t('trusted.pick')}</p> : null}
            {live.length && canEdit ? (
              <Button type="button" variant="outline" size="sm" disabled={working} onClick={() => void backToTrial()}>
                {t('backToTrial')}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      <CleanupLog {...props} fresh={fresh} />
    </GroupCard>
  );
}
