'use client';

import { useEffect, useImperativeHandle, useRef, useState, type FormEvent, type ReactNode, type Ref } from 'react';
import { useTranslations } from 'next-intl';
import { Archive, BellRing, Download, Gauge, Loader2, KeyRound, MessageSquareQuote, UserCheck, UserRound } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ErrorAlert, LoadingBlock } from '@/components/ui/page';
import { Overlay } from '@/components/ui/overlay';
import { SaveBar } from '@/components/ui/save-bar';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import type { FormField } from '@/core/adapter';
import type { PublicBot } from '@/lib/bots/bot-secrets';
import type { AutoReply } from '@/lib/bots/auto-reply';
import type { BotConnection } from '@/lib/bots/telegram-connect';
import { answersButton } from '@/lib/bots/button-answers';
import type { BotSettings } from '@/lib/bots/bot-settings';
import { downloadFile } from '@/lib/http/download-file';
import { hookKind } from '@/lib/bots/hook-notice';
import { cleanExtras } from '@/lib/bots/reply-extras';
import { canGreet, hearsWholeGroup } from '@/lib/bots/platform-abilities';
import { errorText } from '@/lib/http/api-wire-error';
import { getJson } from '@/lib/http/get-json';
import { sendJson } from '@/lib/http/send-json';
import { localTimeZone } from '@/lib/shared/time-zone';
import { usePlatformText } from './platform-text';
import { type AutoPlace, HoursFields, NotifyFields } from './owner-settings';
import { ReplyExtrasFields } from './reply-extras-fields';
import { SettingsGroup } from './settings-group';
import type { BotFlow } from './special-cases';
import { useRefresh } from './use-refresh';

/** 与 bot-settings 里的 KEEP_DAYS 一致；那个文件会带上数据库代码，不能在页面里引入 */
const KEEP_DAYS = [0, 30, 90, 180, 365] as const;

/** 存好以后告诉另一页上的那张表单 */
const SAVED = 'bot-settings-saved';
type SavedElsewhere = { id: string; /** 没带时重新读 */ settings?: BotSettings; by?: unknown };
/** 别的地方改过设置：打开着的表单换成新的，没保存的修改留着 */
export const settingsChanged = (id: string) => window.dispatchEvent(new CustomEvent<SavedElsewhere>(SAVED, { detail: { id } }));

type Access = { name: string; config: Record<string, unknown> };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** 放在别的页面里时，由那边的保存条一起保存 */
export type SettingsHandle = { save: () => Promise<boolean>; discard: () => void };

/** 机器人的设置。part 为 reply 时是和回答有关的几项，放在“自动回复”里；settings 是其余的和接入信息 */
export function BotSettingsForm({
  part,
  ref,
  onDirty,
  bot,
  fields = [],
  canEdit,
  mailReady = false,
  canUseImages = false,
  flows = [],
  business,
  allowAccount,
  extra,
  children,
}: {
  part: 'reply' | 'settings';
  ref?: Ref<SettingsHandle>;
  onDirty?: (dirty: boolean) => void;
  bot: PublicBot;
  fields?: FormField[];
  canEdit: boolean;
  /** 管理员配置好了发信邮箱 */
  mailReady?: boolean;
  canUseImages?: boolean;
  flows?: BotFlow[];
  /** Telegram：机器人接到了谁的个人账号 */
  business?: BotConnection['business'];
  /** 允许或停用一个个人账号；正在处理时没有 */
  allowAccount?: (account: string, allowed: boolean) => void;
  /** 左栏末尾，平台自己的开关 */
  extra?: ReactNode;
  /** 接收地址 */
  children?: ReactNode;
}) {
  const t = useTranslations('BotSettings');
  const a = useTranslations('Dashboard.botEdit');
  const f = useTranslations('ReplyFields');
  const text = usePlatformText();
  const refresh = useRefresh();
  const url = `/api/bots/${encodeURIComponent(bot.id)}/settings`;
  const [saved, setSaved] = useState<{ settings: BotSettings; access: Access } | null>(null);
  const [form, setForm] = useState<typeof saved>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [autoPlace, setAutoPlace] = useState<AutoPlace>(null);
  const [exporting, setExporting] = useState(false);
  /** 保存后会删掉旧记录，先问一句 */
  const [confirming, setConfirming] = useState(false);
  /** 用来看欢迎语的按钮点了有没有人答 */
  const [replies, setReplies] = useState<AutoReply[] | null>(null);
  const hasButtons = Boolean(form?.settings.welcomeExtras.buttons?.length);

  useEffect(() => {
    let stale = false;
    (async () => {
      const res = await fetch(url, { cache: 'no-store' }).catch(() => null);
      const data = await res?.json().catch(() => null);
      if (stale) return;
      if (res?.ok) {
        const loaded = { settings: data.settings as BotSettings, access: { name: bot.name, config: bot.config } };
        setSaved(loaded);
        setForm(loaded);
        setAutoPlace(data.auto ?? null);
      } else setError(errorText(data, t('loadFailed')));
    })();
    return () => {
      stale = true;
    };
    // 保存后由返回值更新，不跟着页面刷新重新载入，免得盖掉正在写的内容
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  useEffect(() => {
    if (!hasButtons) return;
    let stale = false;
    void getJson<{ replies: AutoReply[] }>(`/api/bots/${encodeURIComponent(bot.id)}/replies`, '').then(
      (data) => !stale && setReplies(data.replies),
      () => {},
    );
    return () => {
      stale = true;
    };
    // 在别的标签里加了回复，flows 会跟着页面一起更新
  }, [hasButtons, bot.id, flows]);

  // 打开“听频道里的消息”时，服务器那边同时打开了“群里不插话”
  const live = Boolean(bot.live);
  const wasLive = useRef(live);
  useEffect(() => {
    if (live && !wasLive.current) {
      const quiet = (x: typeof form) => x && { ...x, settings: { ...x.settings, groupMentionOnly: true } };
      setForm(quiet);
      setSaved(quiet);
    }
    wasLive.current = live;
  }, [live]);

  const dirty = canEdit && !same(form, saved);
  const told = useRef(onDirty);
  told.current = onDirty;
  useEffect(() => told.current?.(dirty), [dirty]);
  /** 下面每次渲染都会换成最新的 */
  const handle = useRef<SettingsHandle>({ save: async () => true, discard: () => undefined });
  useImperativeHandle(ref, () => ({ save: () => handle.current.save(), discard: () => handle.current.discard() }), []);

  // 设置分在两页，那一页存过以后，这里没改过的几项跟着换成新的
  const latest = useRef(saved);
  latest.current = saved;
  useEffect(() => {
    const on = async (e: Event) => {
      const { id, by, ...detail } = (e as CustomEvent<SavedElsewhere>).detail;
      if (id !== bot.id || by === handle) return;
      const settings = detail.settings ?? (await getJson<{ settings: BotSettings }>(url, '').catch(() => null))?.settings;
      const old = latest.current;
      if (!old || !settings) return;
      setSaved({ ...old, settings });
      setForm((now) => now && { ...now, settings: { ...settings, ...Object.fromEntries(Object.entries(now.settings).filter(([key, value]) => !same(value, old.settings[key as keyof BotSettings]))) } });
    };
    window.addEventListener(SAVED, on);
    return () => window.removeEventListener(SAVED, on);
  }, [bot.id, url]);

  if (error) return <ErrorAlert error={error} />;
  if (!form || !saved) {
    return (
      <Card className="p-5">
        <LoadingBlock label={t('loading')} lines={6} />
      </Card>
    );
  }

  const { settings, access } = form;
  const set = (patch: Partial<BotSettings>) => setForm({ ...form, settings: { ...settings, ...patch } });
  const setAccess = (patch: Partial<Access>) => setForm({ ...form, access: { ...access, ...patch } });
  const setField = (name: string, value: string | null) => setAccess({ config: { ...access.config, [name]: value } });
  const putAccess = (body: Record<string, unknown>) =>
    sendJson<{ bot: PublicBot }>(`/api/adapters/${bot.platform}/bots/${bot.id}`, 'PUT', body, t('saveFailed'));

  /** 保留得比原来短，保存后会删掉一部分 */
  const deletes = settings.keepDays > 0 && (saved.settings.keepDays === 0 || settings.keepDays < saved.settings.keepDays);
  const check = (): boolean => {
    if (settings.notifyUrl.trim() && !hookKind(settings.notifyUrl)) {
      toast.error(t(/^https?:/i.test(settings.notifyUrl.trim()) ? 'notify.urlBad' : 'notify.wechatBad'));
      document.getElementById('set-notifyUrl')?.focus();
      return false;
    }
    if (!cleanExtras(settings.welcomeExtras)) {
      toast.error(f('needButton'));
      return false;
    }
    if (settings.welcomeExtras.buttons?.length && !settings.welcome.trim() && !settings.welcomeExtras.image) {
      toast.error(t('welcome.needText'));
      return false;
    }
    return true;
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!check()) return;
    if (deletes) setConfirming(true);
    else void save();
  };
  const exportChats = async () => {
    setExporting(true);
    const query = new URLSearchParams({ timezone: localTimeZone() });
    const day = new Date().toLocaleDateString('sv-SE');
    const name = `${saved.access.name} ${day}.csv`;
    if (await downloadFile(`/api/bots/${encodeURIComponent(bot.id)}/export?${query}`, name, t('records.exportFailed'))) toast.success(t('records.exported', { name }));
    setExporting(false);
  };
  const save = async () => {
    setConfirming(false);
    setBusy(true);
    let next = saved;
    let ok = true;
    if (!same(settings, saved.settings)) {
      // 只带上改过的几项，别处刚改的不会被盖回去
      const body: Record<string, unknown> = Object.fromEntries(Object.entries(settings).filter(([key, value]) => !same(value, saved.settings[key as keyof BotSettings])));
      if ('welcomeExtras' in body) body.welcomeExtras = cleanExtras(settings.welcomeExtras) ?? {};
      if ('keepDays' in body) body.keepDaysWas = saved.settings.keepDays;
      const result = await sendJson<{ settings: BotSettings }>(url, 'PUT', body, t('saveFailed'));
      ok = Boolean(result);
      if (result) {
        next = { ...next, settings: result.settings };
        window.dispatchEvent(new CustomEvent<SavedElsewhere>(SAVED, { detail: { id: bot.id, settings: result.settings, by: handle } }));
      }
    }
    if (ok && !same(access, saved.access)) {
      const result = await putAccess(access);
      ok = Boolean(result);
      if (result) next = { ...next, access: { name: result.bot.name, config: result.bot.config } };
    }
    setSaved(next);
    // 没存上的接入信息留着，设置以存好的为准
    setForm(ok ? next : { access, settings: next === saved ? settings : next.settings });
    if (ok) {
      toast.success(t('saved'));
      refresh();
    }
    setBusy(false);
    return ok;
  };
  handle.current = { save: async () => check() && (await save()), discard: () => setForm(saved) };
  const claim = async () => {
    setBusy(true);
    if (await putAccess({ claim: true })) refresh();
    setBusy(false);
  };

  const area = (key: 'welcome' | 'failureReply' | 'aiLimitReply', max: number) => (
    <div className="space-y-2">
      <Label htmlFor={`set-${key}`}>{t(`${key}.label`)}</Label>
      <Textarea
        id={`set-${key}`}
        rows={2}
        maxLength={max}
        value={settings[key]}
        placeholder={t(`${key}.placeholder`)}
        onChange={(e) => set({ [key]: e.target.value })}
      />
      <p className="text-xs text-muted-foreground">{t(`${key}.hint`)}</p>
    </div>
  );
  const toggle = (key: 'groupMentionOnly' | 'alertEmail') => (
    <div className="flex items-start justify-between gap-4">
      <div className="space-y-1">
        <Label htmlFor={`set-${key}`}>{t(`${key}.label`)}</Label>
        <p className="text-xs text-muted-foreground">{t(`${key}.hint`)}</p>
      </div>
      <Switch id={`set-${key}`} checked={settings[key]} onCheckedChange={(on) => set({ [key]: on })} />
    </div>
  );

  return (
    <form onSubmit={submit} className="space-y-4">
      {part === 'settings' && canEdit && !bot.ownerId ? (
        <SettingsGroup icon={UserCheck} title={a('unownedTitle')} hint={a('unownedHint')}>
          <Button type="button" variant="outline" className="w-fit" onClick={() => void claim()} disabled={busy}>
            {a('claim')}
          </Button>
        </SettingsGroup>
      ) : null}
      {part === 'reply' ? (
        <fieldset disabled={!canEdit || busy} className="grid min-w-0 items-start gap-4 3xl:grid-cols-2">
          <SettingsGroup icon={MessageSquareQuote} title={t('group.texts')} hint={t('group.textsHint')}>
            {canGreet(bot.platform) ? (
              <div className="space-y-2">
                {area('welcome', 2000)}
                <ReplyExtrasFields id="set-welcome" bot={bot} value={settings.welcomeExtras} canUseImages={canUseImages} disabled={!canEdit || busy} unanswered={replies ? (text) => !answersButton(text, { replies, flows }) : undefined} onChange={(welcomeExtras) => set({ welcomeExtras })} />
              </div>
            ) : null}
            {area('failureReply', 500)}
            {/* 其他平台只会推送 @ 机器人的群消息 */}
            {hearsWholeGroup(bot) ? toggle('groupMentionOnly') : null}
          </SettingsGroup>
          <SettingsGroup icon={Gauge} title={t('group.limits')} hint={t('group.limitsHint')}>
            <div className="space-y-2">
              <Label htmlFor="set-aiDailyLimit">{t('aiDailyLimit.label')}</Label>
              <Input
                id="set-aiDailyLimit"
                type="number"
                inputMode="numeric"
                min={0}
                max={10000}
                className="max-w-40"
                value={settings.aiDailyLimit || ''}
                placeholder={t('aiDailyLimit.placeholder')}
                onChange={(e) => {
                  const aiDailyLimit = Math.max(0, Math.floor(Number(e.target.value) || 0));
                  // 第一次设上限时先写好一句，免得对方以为机器人坏了
                  const first = aiDailyLimit > 0 && settings.aiDailyLimit === 0 && !settings.aiLimitReply;
                  set({ aiDailyLimit, ...(settings.hours ? {} : { timezone: localTimeZone() }), ...(first ? { aiLimitReply: t('aiLimitReply.default') } : {}) });
                }}
              />
              <p className="text-xs text-muted-foreground">{t('aiDailyLimit.hint')}</p>
            </div>
            {settings.aiDailyLimit > 0 ? area('aiLimitReply', 500) : null}
          </SettingsGroup>
        </fieldset>
      ) : (
        <fieldset disabled={!canEdit || busy} className="grid items-start gap-4 xl:grid-cols-2">
          <div className="grid min-w-0 gap-4">
          {canEdit ? (
            <SettingsGroup icon={BellRing} title={t('group.alerts')} hint={t('group.alertsHint')}>
              <NotifyFields bot={bot} settings={settings} auto={autoPlace} set={set} />
              {/* 管理员没配置发信邮箱时用不了，不显示 */}
              {mailReady ? toggle('alertEmail') : null}
              <HoursFields settings={settings} set={set} />
            </SettingsGroup>
          ) : null}
          {business ? (
            <SettingsGroup icon={UserRound} title={t('business.title')} hint={t('business.hint')}>
              {business.accounts.some((x) => x.allowed && x.connected) ? null : (
                <ol className="list-decimal space-y-2 pl-5 text-sm">
                  {business.canConnect ? null : <li>{t('business.step1')}</li>}
                  <li>{t('business.step2')}</li>
                  <li>{t('business.step3')}</li>
                  <li>{t('business.step4')}</li>
                </ol>
              )}
              {business.accounts.length ? (
                <ul className="space-y-3 text-sm">
                  {business.accounts.map(({ id, name, canReply, connected, allowed }) => (
                    <li key={id} className="flex items-center gap-3">
                      <p className="min-w-0 flex-1 break-words">
                        {t(!allowed ? 'business.asks' : !connected ? 'business.gone' : canReply ? 'business.on' : 'business.noReply', { name })}
                      </p>
                      {canEdit ? (
                        <Button type="button" size="sm" variant={allowed ? 'outline' : 'default'} disabled={!allowAccount} onClick={() => allowAccount?.(id, !allowed)}>
                          {t(!allowed ? 'business.allow' : connected ? 'business.stop' : 'business.remove')}
                        </Button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
              <p className="text-xs text-muted-foreground">{t('business.note')}</p>
            </SettingsGroup>
          ) : null}
          {extra}
          </div>
          <div className="grid min-w-0 gap-4">
          {canEdit ? (
            <SettingsGroup icon={KeyRound} title={a('configTitle')}>
              {bot.configUnreadable ? (
                <Alert variant="destructive">
                  <AlertDescription>{a('configUnreadable')}</AlertDescription>
                </Alert>
              ) : null}
              <div className="space-y-2">
                <Label htmlFor="edit-name">{a('botNameLabel')}</Label>
                <Input id="edit-name" required maxLength={100} value={access.name} onChange={(e) => setAccess({ name: e.target.value })} />
              </div>
              {children}
              {fields.map((field) => {
                const cleared = access.config[field.name] === null;
                const configured = bot.configuredSecrets.includes(field.name);
                return (
                  <div key={field.name} className="space-y-2">
                    <div className="flex items-baseline justify-between gap-3">
                      <Label htmlFor={`edit-${field.name}`}>{text.label(bot.platform, field)}</Label>
                      {!field.required && !cleared && configured ? (
                        <button
                          type="button"
                          className="text-xs text-muted-foreground underline-offset-4 hover:underline"
                          onClick={() => setField(field.name, null)}
                        >
                          {a('secretClear')}
                        </button>
                      ) : null}
                    </div>
                    <Input
                      id={`edit-${field.name}`}
                      type={field.type || 'text'}
                      autoComplete={field.type === 'password' ? 'new-password' : 'off'}
                      value={(access.config[field.name] as string) || ''}
                      placeholder={cleared ? a('secretCleared') : configured ? a('secretSaved') : text.placeholder(bot.platform, field)}
                      onChange={(e) => setField(field.name, e.target.value)}
                    />
                  </div>
                );
              })}
            </SettingsGroup>
          ) : null}
          {canEdit ? (
            <SettingsGroup icon={Archive} title={t('group.records')}>
              <div className="space-y-2">
                <Label htmlFor="set-keepDays">{t('keepDays.label')}</Label>
                <Select value={String(settings.keepDays)} onValueChange={(x) => set({ keepDays: Number(x) as BotSettings['keepDays'] })}>
                  <SelectTrigger id="set-keepDays" className="max-w-60">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {KEEP_DAYS.map((days) => (
                      <SelectItem key={days} value={String(days)}>
                        {days ? t('keepDays.days', { days }) : t('keepDays.forever')}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">{t(settings.keepDays ? 'keepDays.hint' : 'keepDays.capHint')}</p>
              </div>
              <div className="space-y-2">
                <Button type="button" variant="outline" className="w-fit" disabled={exporting} onClick={() => void exportChats()}>
                  {exporting ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />}
                  {t(exporting ? 'records.exporting' : 'records.export')}
                </Button>
                <p className="text-xs text-muted-foreground">{t('records.exportHint')}</p>
              </div>
            </SettingsGroup>
          ) : null}
          </div>
        </fieldset>
      )}
      <Overlay isOpen={confirming} onClose={() => setConfirming(false)} title={t('keepDays.confirmTitle')}>
        <div className="space-y-5">
          <p className="text-sm">{t('keepDays.confirm', { days: settings.keepDays })}</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setConfirming(false)}>
              {t('keepDays.cancel')}
            </Button>
            <Button type="button" variant="destructive" onClick={() => void save()}>
              {t('keepDays.submit')}
            </Button>
          </div>
        </div>
      </Overlay>
      {onDirty ? null : <SaveBar dirty={dirty} busy={busy} onDiscard={() => setForm(saved)} />}
    </form>
  );
}
