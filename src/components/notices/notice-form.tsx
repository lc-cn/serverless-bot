'use client';

import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { TargetsPicker, type PickedTarget } from '@/components/schedule/targets-picker';
import { defaultBot, type ScheduleBot } from '@/components/schedule/schedule-form';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Link, useRouter } from '@/i18n/navigation';
import { canBroadcastToPeople, canPush } from '@/lib/bots/platform-abilities';
import { sendJson } from '@/lib/http/send-json';
import { composeNotice, readsChinese } from '@/lib/notices/compose';
import type { FeedConfig } from '@/lib/notices/feed/config';
import { HOOK_DEFAULTS, isRepo, type HookConfig } from '@/lib/notices/hook/config';
import type { BotSettings } from '@/lib/bots/bot-settings';
import { getJson } from '@/lib/http/get-json';
import { configDefaults, MAX_WORDS, sampleOf, type NoticeConfig, type NoticeKind } from '@/lib/notices/settings';
import type { PublicNotice } from '@/lib/notices/store';
import { FeedForm } from './feed-form';
import { HookForm } from './hook-form';

const splitWords = (text: string) => [...new Set(text.split(/[,，、;；\n]+/).map((x) => x.trim()).filter(Boolean))];

/** 新建和修改自动消息：什么时候发（各来源自己的表单）、发给谁、写什么名字 */
export function NoticeForm({ kind, bots, notice, botId: firstBot, suggestedName = '', suggestedConfig, children }: { kind: NoticeKind; bots: ScheduleBot[]; notice?: PublicNotice; botId?: string; /** 从例子新建时先填好的名字 */ suggestedName?: string; suggestedConfig?: Partial<HookConfig>; /** 新建时放“什么时候发”的选择 */ children?: ReactNode }) {
  const t = useTranslations('Notices');
  const s = useTranslations('Dashboard.schedule');
  const ui = useTranslations('Ui');
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [botId, setBotId] = useState(notice?.botId ?? firstBot ?? defaultBot(bots) ?? '');
  const [config, setConfig] = useState<NoticeConfig>(notice?.config ?? (kind === 'hook' ? { ...HOOK_DEFAULTS, ...suggestedConfig } : configDefaults(kind)));
  const [to, setTo] = useState<PickedTarget[]>(notice?.targets ?? []);
  const [name, setName] = useState(notice?.name ?? suggestedName);
  /** 帮主人起的，没改过的话，换了网站就跟着换 */
  const [autoName, setAutoName] = useState('');
  const [words, setWords] = useState(notice?.words.join(readsChinese(...notice.words) ? '，' : ', ') ?? '');
  const bot = bots.find((b) => b.id === botId);

  // 陌生人能填的表单，先只发给主人自己：用“有事通知哪里”设好的那个人
  const open = !notice && kind === 'hook' && !isRepo((config as HookConfig).app);
  const people = Boolean(bot && canPush(bot.platform) && canBroadcastToPeople(bot.platform));
  useEffect(() => {
    if (!open || !people) return;
    let stale = false;
    void getJson<{ settings: BotSettings }>(`/api/bots/${encodeURIComponent(botId)}/settings`, '').then(
      ({ settings: { notifyTo } }) => {
        if (!stale && notifyTo?.type === 'private') setTo((list) => (list.length ? list : [{ type: 'private', id: notifyTo.id, name: notifyTo.name }]));
      },
      () => undefined,
    );
    return () => {
      stale = true;
    };
  }, [open, people, botId]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!to.length) return void toast.error(s('needRecipient'));
    const list = splitWords(words);
    if (list.length > MAX_WORDS || list.some((w) => w.length > 40)) return void toast.error(t('wordsMany', { max: MAX_WORDS }));
    setSaving(true);
    const saved = await sendJson<{ notice: PublicNotice }>(notice ? `/api/notices/${notice.id}` : '/api/notices', notice ? 'PATCH' : 'POST', { kind, botId, name, words: list, config, targets: to }, ui('saveFailed'));
    if (!saved) return setSaving(false);
    toast.success(t('saved'));
    // 外部消息保存后才有接收地址，留在这一页接着填
    router.push(kind === 'hook' && !notice ? `/schedule/${saved.notice.id}` : `/schedule?bot=${encodeURIComponent(botId)}`);
    router.refresh();
    if (notice) setSaving(false);
  };

  const named = (suggested: string) => {
    setName((now) => (now && now !== autoName ? now : suggested));
    setAutoName(suggested);
  };
  const toGroup = to.some((x) => x.type !== 'private');
  const source = { toGroup, noticeId: notice?.id, onName: named };
  const sample = composeNotice(name || t('namePlaceholder'), sampleOf(kind, config, readsChinese(name || t('namePlaceholder'))), { mask: toGroup });

  return (
    <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_24rem]">
      <Card className="p-5">
        <form onSubmit={submit} className="space-y-6">
          {children}
          <div className="space-y-2 empty:hidden">
            {bots.length > 1 && !firstBot ? (
              <>
            <Label htmlFor="notice-bot">{s('bot')}</Label>
            <Select
              value={botId}
              onValueChange={(id) => {
                setBotId(id);
                // 别的机器人的群和人用不了，飞书这些群照样能发
                setTo((list) => list.filter((x) => x.type === 'hook'));
              }}
            >
              <SelectTrigger id="notice-bot">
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
            {bot && !canPush(bot.platform) ? <p className="text-sm text-warning">{s('hookOnly')}</p> : null}
          </div>
          {kind === 'feed' ? <FeedForm {...source} value={config as FeedConfig} onChange={setConfig} /> : <HookForm {...source} saved={notice?.config as HookConfig | undefined} value={config as HookConfig} onChange={setConfig} />}
          {bot ? <TargetsPicker bot={bot} value={to} onChange={setTo} test={{ url: '/api/notices/test', body: { kind, config, name: name || t('namePlaceholder'), noticeId: notice?.id }, ready: true }} /> : null}
          <div className="space-y-2">
            <Label htmlFor="notice-name">{t('name')}</Label>
            <Input id="notice-name" required maxLength={60} value={name} placeholder={t('namePlaceholder')} onChange={(e) => setName(e.target.value)} />
            <p className="text-xs text-muted-foreground">{t('nameHint')}</p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="notice-words">{t('words')}</Label>
            <Input id="notice-words" maxLength={900} value={words} placeholder={t('wordsPlaceholder')} onChange={(e) => setWords(e.target.value)} />
            <p className="text-xs text-muted-foreground">{t('wordsHint')}</p>
          </div>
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
      <Card className="gap-0 overflow-hidden p-0 max-xl:hidden">
        <div className="border-b border-border px-5 py-3">
          <h2 className="text-base font-semibold">{t('preview')}</h2>
          <p className="truncate text-xs text-muted-foreground">{t('previewTo', { name: to.map((x) => x.name || x.id).join(s('comma')) || t('previewNobody') })}</p>
        </div>
        <div className="min-h-56 bg-muted p-4">
          <p className="w-fit max-w-[85%] whitespace-pre-wrap break-words rounded-xl border border-border bg-card px-3 py-2 text-sm">{sample}</p>
        </div>
      </Card>
    </div>
  );
}
