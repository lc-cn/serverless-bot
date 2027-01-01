'use client';

import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { Link, useRouter } from '@/i18n/navigation';
import { ReplyExtrasFields } from '@/components/bot/reply-extras-fields';
import { canPush } from '@/lib/bots/platform-abilities';
import { cleanExtras, hasExtras, imagePath, type ReplyExtras } from '@/lib/bots/reply-extras';
import type { ScheduledItem } from '@/lib/bots/scheduled-message';
import { sendJson } from '@/lib/http/send-json';
import { fromCron, toCron, type ScheduleTime } from '@/lib/shared/schedule-time';
import { TargetsPicker, type PickedTarget } from './targets-picker';
import { cn } from '@/lib/shared/utils';
import { useWhenText } from './use-when-text';
import { TimeFields } from './time-fields';
import { localTimeZone } from '@/lib/shared/time-zone';
import { TimeZoneSelect } from './time-zone';

/** 没说用哪个时，先选能主动发消息的 */
export const defaultBot = (bots: ScheduleBot[]) => (bots.find((b) => canPush(b.platform)) ?? bots[0])?.id;

export type ScheduleBot = { id: string; name: string; platform: string };
const MORNING: ScheduleTime = { repeat: 'daily', time: '09:00', weekday: 1, day: 1 };

/** 新建和编辑定时消息共用；以前绑定流水线的定时任务也能在这里改时间 */
export function ScheduleForm({
  bots,
  task,
  jobName,
  botId: firstBot,
  example,
  canUseImages = false,
  children,
}: {
  bots: ScheduleBot[];
  task?: ScheduledItem;
  jobName?: string;
  /** 新建时先选好的机器人 */
  botId?: string;
  /** 从例子新建时先填好的时间和内容 */
  example?: { at: ScheduleTime; text: string };
  canUseImages?: boolean;
  /** 新建时放在最上面的“什么时候发”选择 */
  children?: ReactNode;
}) {
  const t = useTranslations('Dashboard.schedule');
  const ui = useTranslations('Ui');
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [botId, setBotId] = useState(task?.botId ?? firstBot ?? defaultBot(bots) ?? '');
  const [to, setTo] = useState<PickedTarget[]>(task?.message?.targets ?? []);
  const [text, setText] = useState(task?.message?.text ?? example?.text ?? '');
  const [extras, setExtras] = useState<ReplyExtras>(task?.message?.extras ?? {});
  const parsed = task ? fromCron(task.cronExpr) : (example?.at ?? MORNING);
  const [at, setAt] = useState(parsed ?? MORNING);
  const [custom, setCustom] = useState(parsed === null);
  const [cron, setCron] = useState(task?.cronExpr ?? toCron(example?.at ?? MORNING));
  const [timezone, setTimezone] = useState(task?.timezone ?? '');
  /** 执行自己写的流水线，没有收件人和内容 */
  const isJob = Boolean(task && !task.message);
  const bot = bots.find((b) => b.id === botId);
  /** 不能主动发的平台只能发到飞书这些群，那边只收文字 */
  const canExtra = Boolean(bot && canPush(bot.platform));
  const sending = (canExtra && cleanExtras(extras)) || undefined;
  /** 从一个机器人里点进来的，就用它，不用再选 */
  const choosesBot = bots.length > 1 && !firstBot;
  const whenText = useWhenText();
  const f = useTranslations('ReplyFields');

  useEffect(() => {
    // 新建时用浏览器所在的时区
    setTimezone((zone) => zone || localTimeZone());
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!isJob && !to.length) {
      toast.error(t('needRecipient'));
      return;
    }
    if (!isJob && canExtra && !sending) return void toast.error(f('needButton'));
    setSaving(true);
    const body = {
      botId,
      timezone,
      cronExpr: custom ? cron : toCron(at),
      ...(isJob ? {} : { message: { targets: to, text, ...(hasExtras(sending) ? { extras: sending } : {}) } }),
    };
    const saved = await sendJson(task ? `/api/scheduled-tasks/${task.id}` : '/api/scheduled-tasks', task ? 'PATCH' : 'POST', body, ui('saveFailed'));
    if (saved) {
      router.push(`/schedule?bot=${encodeURIComponent(botId)}`);
      router.refresh();
    } else {
      setSaving(false);
    }
  };

  return (
    <div className={cn('grid items-start gap-6', !isJob && 'xl:grid-cols-[minmax(0,1fr)_24rem]')}>
    <Card className="p-5">
      <form onSubmit={submit} className="space-y-6">
        {children}
        {isJob ? <p className="text-sm text-muted-foreground">{t('jobNote', { name: jobName ?? '' })}</p> : null}
        <div className="space-y-2 empty:hidden">
          {choosesBot ? (
          <>
          <Label htmlFor="task-bot">{t('bot')}</Label>
          <Select
            value={botId}
            onValueChange={(id) => {
              if (id === botId) return;
              setBotId(id);
              // 别的机器人的群和人用不了，飞书这些群照样能发
              setTo((list) => list.filter((x) => x.type === 'hook'));
              const next = bots.find((b) => b.id === id);
              const links = (extras.buttons ?? []).filter((b) => b.url?.trim()).map((b) => `${b.text.trim()} ${b.url!.trim()}`.trim());
              if (next && !canPush(next.platform) && (extras.image || extras.buttons?.length)) {
                // 换成只能发文字的：网址写进内容里，别的去掉
                if (links.length) setText([text.trimEnd(), ...links].filter(Boolean).join('\n'));
                setExtras({});
                toast.info(t('extrasGone'));
              } else if (extras.image) {
                // 图片跟着机器人存，那个机器人删掉以后就打不开了
                setExtras({ ...extras, image: undefined });
                toast.info(t('imageGone'));
              }
            }}
          >
            <SelectTrigger id="task-bot">
              <SelectValue placeholder={ui('pleaseSelect')} />
            </SelectTrigger>
            <SelectContent>
              {bots.map((b) => (
                <SelectItem key={b.id} value={b.id}>
                  {b.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          </>
          ) : null}
          {bot && !isJob && !canPush(bot.platform) ? <p className="text-sm text-warning">{t('hookOnly')}</p> : null}
        </div>

        {isJob ? null : (
          <>
            {bot ? <TargetsPicker bot={bot} value={to} onChange={setTo} test={{ url: '/api/scheduled-tasks/test', body: { text, extras: sending, taskId: task?.id }, ready: Boolean(text.trim()) && (!canExtra || Boolean(sending)), why: text.trim() ? f('needButton') : undefined }} /> : null}
            <div className="space-y-2">
              <Label htmlFor="task-text">{t('text')}</Label>
              <Textarea
                id="task-text"
                required
                rows={4}
                maxLength={4000}
                value={text}
                placeholder={t('textPlaceholder')}
                onChange={(e) => setText(e.target.value)}
              />
              {canExtra ? <ReplyExtrasFields id="task" bot={bot!} value={extras} onChange={setExtras} canUseImages={canUseImages} /> : null}
              {hasExtras(extras) && to.some((x) => x.type === 'hook') ? <p className="text-xs text-muted-foreground">{t('hookTextOnly')}</p> : null}
            </div>
          </>
        )}

        <fieldset className="min-w-0 space-y-2">
          <Label htmlFor="task-repeat">{t('when')}</Label>
          <TimeFields timezone={timezone} at={at} onChange={setAt} custom={{ on: custom, cron, setOn: setCustom, setCron }}>
            <TimeZoneSelect value={timezone} onChange={setTimezone} />
          </TimeFields>
        </fieldset>

        <div className="flex justify-end gap-2">
          <Button asChild variant="outline">
            <Link href={`/schedule?bot=${encodeURIComponent(botId)}`}>{ui('cancel')}</Link>
          </Button>
          <Button type="submit" disabled={saving || !botId}>
            {saving ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {ui('save')}
          </Button>
        </div>
      </form>
    </Card>
    {/* 宽屏右边看发出去的样子 */}
    {isJob ? null : (
      <Card className="gap-0 overflow-hidden p-0 max-xl:hidden">
        <div className="border-b border-border px-5 py-3">
          <h2 className="text-base font-semibold">{t('preview')}</h2>
          <p className="truncate text-xs text-muted-foreground">{t('previewTo', { name: to.map((x) => x.name || x.id).join('、') || t('previewNobody') })}</p>
        </div>
        <div className="min-h-56 space-y-3 bg-muted p-4">
          <p className="text-center text-xs text-muted-foreground">{whenText(custom ? cron : toCron(at))}</p>
          <div className="w-fit max-w-[85%] space-y-1.5">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {canExtra && extras.image ? <img src={imagePath(extras.image)} alt="" className="max-h-60 max-w-full rounded-xl border border-border" /> : null}
            <p className="w-fit whitespace-pre-wrap break-words rounded-xl border border-border bg-card px-3 py-2 text-sm">{text.trim() || t('textPlaceholder')}</p>
            {canExtra && extras.buttons?.some((b) => b.text.trim()) ? (
              <div className="flex flex-wrap gap-1.5">
                {extras.buttons.map((b, i) => (b.text.trim() ? <span key={i} className="break-words rounded-lg border border-primary-line bg-card px-3 py-1.5 text-[13px] text-brand">{b.text}</span> : null))}
              </div>
            ) : null}
          </div>
        </div>
      </Card>
    )}
    </div>
  );
}
