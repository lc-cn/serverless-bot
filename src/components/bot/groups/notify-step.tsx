'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2, Send } from 'lucide-react';
import { RecipientPicker } from '@/components/schedule/recipient-picker';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Overlay } from '@/components/ui/overlay';
import { Segmented } from '@/components/ui/segmented';
import { hookKind } from '@/lib/bots/hook-notice';
import type { GroupsOverview } from '@/lib/groups/overview';
import { sendJson } from '@/lib/http/send-json';
import { cn } from '@/lib/shared/utils';

type Notify = GroupsOverview['notify'];
const NOBODY = { type: 'private' as const, id: '', name: '' };

/** 有事通知哪里：发一条测试，主人说收到了才算设好 */
export function NotifyStep({ bot, value, first, onDone, onClose }: { bot: { id: string; platform: string }; value: Notify; /** 正在打开第一张卡片 */ first: boolean; onDone: (notify: Notify) => void; onClose: () => void }) {
  const t = useTranslations('Groups.notify');
  const b = useTranslations('BotSettings.notify');
  const [way, setWay] = useState<'chat' | 'url'>(!value.notifyTo && value.notifyUrl ? 'url' : 'chat');
  const [to, setTo] = useState(value.notifyTo ?? NOBODY);
  const [url, setUrl] = useState(value.notifyUrl);
  const [busy, setBusy] = useState(false);
  /** 测试已经发出，等主人说收没收到 */
  const [sent, setSent] = useState<'asking' | 'no' | null>(null);
  const bad = Boolean(url.trim()) && !hookKind(url);
  const ready = way === 'chat' ? Boolean(to.id.trim()) : Boolean(url.trim()) && !bad;
  const base = `/api/bots/${encodeURIComponent(bot.id)}`;
  /** 换了一种方式，另一种原来设好的留着 */
  const chosen: Notify = way === 'chat' ? { notifyTo: { ...to, id: to.id.trim() }, notifyUrl: value.notifyUrl } : { notifyTo: value.notifyTo, notifyUrl: url.trim() };

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    await work();
    setBusy(false);
  };
  const test = () =>
    run(async () => {
      // 只试这次选的，不然两边都收到，分不清是哪边通了
      const only = way === 'chat' ? { notifyTo: chosen.notifyTo } : { notifyUrl: chosen.notifyUrl };
      if (await sendJson(`${base}/notify-test`, 'POST', only, b('testFailed'))) setSent('asking');
    });
  const confirm = () =>
    run(async () => {
      if (await sendJson(`${base}/groups/notify`, 'PUT', chosen, t('failed'))) onDone(chosen);
    });

  return (
    <Overlay isOpen onClose={onClose} title={t(first ? 'firstTitle' : 'title')}>
      <div className="space-y-5">
        <p className="text-sm text-muted-foreground">{t('why')}</p>
        <Segmented
          label={t('way')}
          value={way}
          options={(['chat', 'url'] as const).map((x) => ({ value: x, label: t(`ways.${x}`) }))}
          onChange={(x) => {
            setWay(x);
            setSent(null);
          }}
        />
        {way === 'chat' ? (
          <>
            <RecipientPicker
              bot={bot}
              label={t('to')}
              value={to}
              onChange={(x) => {
                setTo(x);
                setSent(null);
              }}
            />
            {bot.platform === 'qq' && to.type === 'private' ? <p className="text-xs text-muted-foreground">{t('qqFriend')}</p> : null}
            {to.type === 'group' && to.id ? <p className="text-xs text-muted-foreground">{t('seenByGroup')}</p> : null}
          </>
        ) : (
          <div className="space-y-2">
            <Label htmlFor="groups-notify-url">{b('url')}</Label>
            <Input
              id="groups-notify-url"
              inputMode="url"
              autoComplete="off"
              maxLength={500}
              value={url}
              placeholder={b('urlPlaceholder')}
              aria-invalid={bad}
              onChange={(e) => {
                setUrl(e.target.value);
                setSent(null);
              }}
            />
            <p className={cn('text-xs', bad ? 'text-destructive' : 'text-muted-foreground')}>{b(bad ? 'urlBad' : hookKind(url) === 'dingtalk' ? 'dingtalk' : 'urlHint')}</p>
          </div>
        )}
        {sent === 'asking' ? (
          <div className="space-y-3 rounded-lg bg-primary-soft p-3 text-sm" role="status">
            <p>{t('sent')}</p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" disabled={busy} onClick={() => void confirm()}>
                {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
                {t('got')}
              </Button>
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setSent('no')}>
                {t('notGot')}
              </Button>
            </div>
          </div>
        ) : (
          <>
            {sent === 'no' ? <p className="rounded-lg bg-warning-soft px-3 py-2 text-[13px]" role="status">{t(way === 'url' ? 'tryUrl' : bot.platform === 'qq' ? 'tryQq' : 'tryChat')}</p> : null}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
                {t('cancel')}
              </Button>
              <Button type="button" disabled={busy || !ready} onClick={() => void test()}>
                {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Send aria-hidden />}
                {t('test')}
              </Button>
            </div>
          </>
        )}
      </div>
    </Overlay>
  );
}
