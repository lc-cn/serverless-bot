'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { FlaskConical, Loader2, Play, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/ui/copy-button';
import { Input } from '@/components/ui/input';
import { Overlay } from '@/components/ui/overlay';
import type { Preview } from '@/lib/groups/cleanup-log';
import type { Hit } from '@/lib/groups/rules';
import { sendJson } from '@/lib/http/send-json';
import { missingIn } from './access-part';
import type { GroupCardProps } from './group-card';
import { useCommunityName } from './community-name';

/** 试运行：还没有真的删。演示哪些会被处理，主人看过以后点正式开始 */
export function CleanupTrial({ bot, scope, settings, communities, canEdit, reload }: Pick<GroupCardProps<'cleanup'>, 'bot' | 'scope' | 'settings' | 'communities' | 'canEdit' | 'reload'>) {
  const t = useTranslations('Groups.cleanup');
  const nameOf = useCommunityName(bot.platform);
  const waiting = communities.filter((c) => c.liveAt === null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [text, setText] = useState('');
  const [result, setResult] = useState<{ hit: Hit | null } | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const base = `/api/bots/${encodeURIComponent(bot.id)}/groups/cleanup`;
  const { links, sites, words } = settings;
  const rules = JSON.stringify([links, sites, words]);
  const trial = waiting.length > 0;
  useEffect(() => {
    setResult(null);
    if (!trial) return;
    let gone = false;
    void sendJson<Preview>(`${base}/preview`, 'POST', { communityId: scope }, t('previewFailed')).then((x) => !gone && setPreview(x));
    return () => {
      gone = true;
    };
    // t 在页面刷新时会变，不用再读一遍
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, scope, trial, rules]);

  if (!communities.length) return null;
  const test = async () => {
    setBusy(true);
    setResult(await sendJson<{ hit: Hit | null }>(`${base}/preview`, 'POST', { communityId: scope, text }, t('previewFailed')));
    setBusy(false);
  };
  /** 正式开始以后加了新词，也要能先试 */
  const tryIt = (
    <>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void test();
        }}
      >
        <Input
          className="min-w-0 flex-1 bg-card"
          value={text}
          maxLength={4000}
          aria-label={t('tryLabel')}
          placeholder={t('tryLabel')}
          onChange={(e) => {
            setText(e.target.value);
            setResult(null);
          }}
        />
        <Button type="submit" variant="outline" disabled={busy || !text.trim()}>
          {t('try')}
        </Button>
      </form>
      {result ? <p role="status">{result.hit ? t('wouldHandle', { rule: t(`rule.${result.hit.rule}`), found: result.hit.found ?? '' }) : t('wouldKeep')}</p> : null}
    </>
  );
  if (!trial) {
    // 删不了的群，上面已经说了缺什么，不能又说正在清理
    const cannot = communities.some((c) => {
      const { must, unheard } = missingIn(bot.platform, c);
      return must.length > 0 || unheard;
    });
    if (cannot) return null;
    return (
      <div className="space-y-3 text-sm">
        <p className="flex items-start gap-2">
          <ShieldCheck className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
          {t('live')}
        </p>
        {tryIt}
      </div>
    );
  }
  const start = async () => {
    setBusy(true);
    const done = await sendJson(`${base}/live`, 'PUT', { communityIds: waiting.map((c) => c.id), live: true }, t('startFailed'));
    if (done) {
      await reload();
      setAsking(false);
    }
    setBusy(false);
  };
  return (
    <div className="space-y-3 rounded-lg bg-primary-soft p-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-56 items-start gap-2">
          <FlaskConical className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden />
          <p className="min-w-0 font-medium">{waiting.length === communities.length ? t('trial') : t('trialSome', { count: waiting.length, name: nameOf(waiting[0]) })}</p>
        </div>
        {canEdit ? (
          <Button type="button" size="sm" onClick={() => setAsking(true)}>
            <Play aria-hidden />
            {t('start')}
          </Button>
        ) : null}
      </div>
      {preview?.samples.length ? (
        <div className="space-y-1.5">
          <p className="text-[13px] text-muted-foreground">{t('previewSome', { looked: preview.looked })}</p>
          <ul className="space-y-1">
            {preview.samples.map((x, i) => (
              <li key={i} className="flex gap-2 rounded-md bg-card px-2.5 py-1.5 text-[13px]">
                <span className="min-w-0 flex-1 break-words">{x.name ? t('says', { name: x.name, text: x.text }) : x.text}</span>
                <span className="shrink-0 text-muted-foreground">{t(`rule.${x.rule}`)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : preview ? (
        <p className="text-[13px] text-muted-foreground">{preview.looked ? t('previewNone', { looked: preview.looked }) : t('previewEmpty')}</p>
      ) : null}
      {tryIt}
      <Overlay isOpen={asking} onClose={() => setAsking(false)} title={t('startTitle')}>
        <div className="space-y-4 text-sm">
          <p>{t('startText', { count: waiting.length })}</p>
          <div className="space-y-2">
            <p className="text-muted-foreground">{t('announce')}</p>
            <div className="flex items-start gap-2 rounded-lg bg-muted p-3">
              <p className="min-w-0 flex-1 break-words">{t('announcement')}</p>
              <CopyButton text={t('announcement')} />
            </div>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={() => setAsking(false)}>
              {t('notYet')}
            </Button>
            <Button type="button" disabled={busy} onClick={() => void start()}>
              {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
              {t('start')}
            </Button>
          </div>
        </div>
      </Overlay>
    </div>
  );
}
