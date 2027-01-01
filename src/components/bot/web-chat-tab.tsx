'use client';

import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react';
import { useLocale, useMessages, useTranslations } from 'next-intl';
import { Bot, Code, ExternalLink, ImagePlus, Loader2, Palette, Plus, Store, X, type LucideIcon } from 'lucide-react';
import { toast } from 'sonner';
import type { WebChatForm } from '@/app/api/bots/[bot_id]/web-chat/route';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { CopyButton } from '@/components/ui/copy-button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ErrorAlert, LoadingBlock } from '@/components/ui/page';
import { SaveBar } from '@/components/ui/save-bar';
import { Segmented } from '@/components/ui/segmented';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { ChatWindow, lookStyle, type WebChatTexts } from '@/components/webchat/chat-window';
import { useWebChatDomain, WebChatDomain } from './web-chat-domain';
import { LauncherIcon } from '@/components/webchat/icons';
import { imagePath } from '@/lib/bots/reply-extras';
import { getJson, reason } from '@/lib/http/get-json';
import { qrImage } from '@/lib/shared/qr-image';
import { sendJson } from '@/lib/http/send-json';
import { uploadReplyImage } from '@/lib/http/upload-image';
import { cn } from '@/lib/shared/utils';
import { localTimeZone } from '@/lib/shared/time-zone';
import { chatPath, MAX_QUESTION, MAX_QUESTIONS, type WebChatLook } from '@/lib/webchat/look';

const COLORS = ['#0b7c8e', '#12805c', '#3f7d20', '#c2410c', '#b8860b', '#be123c', '#334155', '#111827'];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const noChange = () => () => {};

function Group({ icon: Icon, title, hint, className, children }: { icon: LucideIcon; title: string; hint?: string; className?: string; children: ReactNode }) {
  return (
    <Card className={cn('min-w-0 gap-5 p-5', className)}>
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-brand" aria-hidden>
          <Icon className="size-4" />
        </span>
        <div className="min-w-0">
          <h2 className="text-base font-semibold">{title}</h2>
          {hint ? <p className="text-sm text-muted-foreground">{hint}</p> : null}
        </div>
      </div>
      {children}
    </Card>
  );
}

function CopyRow({ label, value, children }: { label: string; value: string; children?: ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <code className="min-w-0 flex-1 rounded-lg bg-muted px-3 py-2 text-xs wrap-anywhere sm:text-sm">{value}</code>
      <CopyButton text={value} label={label} />
      {children}
    </div>
  );
}

/** 放到网站上的代码和能直接发给客人的链接 */
function Install({ botId, canEdit }: { botId: string; canEdit: boolean }) {
  const t = useTranslations('WebChatTab');
  const origin = useSyncExternalStore(noChange, () => window.location.origin, () => '');
  const domain = useWebChatDomain(botId);
  const link = domain.ready ? `https://${domain.state!.saved!.domain}/` : `${origin}${chatPath(botId)}`;
  return (
    <Group icon={Code} title={t('install')}>
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="space-y-2">
          <h3 className="text-sm font-medium">{t('link')}</h3>
          <CopyRow label={t('copyLink')} value={link}>
            <Button asChild variant="outline" size="icon" className="shrink-0">
              <a href={link} target="_blank" rel="noopener" aria-label={t('openLink')} title={t('openLink')}>
                <ExternalLink aria-hidden />
              </a>
            </Button>
          </CopyRow>
          <div className="flex items-start gap-3">
            {/* 二维码图片是现画的 data 网址 */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {origin ? <img src={qrImage(link)} alt={t('qr')} className="size-28 shrink-0 rounded-lg border border-border bg-white" /> : null}
            <p className="text-xs text-muted-foreground">{t('linkHint')}</p>
          </div>
        </div>
        <div className="space-y-2">
          <h3 className="text-sm font-medium">{t('embed')}</h3>
          <CopyRow label={t('copyCode')} value={`<script src="${origin}/webchat.js" data-bot="${botId}" async></script>`} />
          <p className="text-xs text-muted-foreground">{t('embedHint', { tag: '</body>' })}</p>
        </div>
      </div>
      <WebChatDomain canEdit={canEdit} {...domain} />
    </Group>
  );
}

function PictureField({ botId, label, value, canUpload, onChange }: { botId: string; label: string; value?: string; canUpload: boolean; onChange: (id?: string) => void }) {
  const t = useTranslations('WebChatTab');
  const x = useTranslations('ReplyExtras');
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  if (!canUpload && !value) return null;
  const upload = async (picked: File | undefined) => {
    if (!picked) return;
    setBusy(true);
    try {
      onChange(await uploadReplyImage(botId, picked, { unreadable: x('unreadable'), failed: x('uploadFailed') }));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : x('uploadFailed'));
    }
    setBusy(false);
  };
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">{label}</p>
      <div className="flex items-center gap-2">
        {value ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={imagePath(value)} alt={label} className="size-11 rounded-lg border border-border object-cover" />
        ) : null}
        {canUpload ? (
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => file.current?.click()}>
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : <ImagePlus aria-hidden />}
            {t(value ? 'changePicture' : 'addPicture')}
          </Button>
        ) : null}
        {value ? (
          <Button type="button" variant="ghost" size="icon-sm" aria-label={t('removePicture', { what: label })} onClick={() => onChange(undefined)}>
            <X aria-hidden />
          </Button>
        ) : null}
        <input
          ref={file}
          type="file"
          accept="image/*"
          hidden
          aria-label={label}
          onChange={(e) => {
            void upload(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </div>
    </div>
  );
}

/** 网页聊天窗口：放到网站上、改样子、写商家和机器人的信息，旁边马上看到效果 */
export function WebChatTab({ bot, canEdit, canUseImages }: { bot: { id: string; name: string }; canEdit: boolean; canUseImages: boolean }) {
  const t = useTranslations('WebChatTab');
  const locale = useLocale();
  const texts = (useMessages() as unknown as { WebChat: WebChatTexts }).WebChat;
  const url = `/api/bots/${encodeURIComponent(bot.id)}/web-chat`;
  const [saved, setSaved] = useState<WebChatForm | null>(null);
  const [form, setForm] = useState<WebChatForm | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  /** 窄屏上放不下两边，切换着看 */
  const [show, setShow] = useState<'edit' | 'preview'>('edit');

  useEffect(() => {
    let stale = false;
    getJson<WebChatForm>(url, t('loadFailed')).then(
      (data) => {
        if (stale) return;
        setSaved(data);
        setForm(data);
      },
      (e) => !stale && setError(reason(e, t('loadFailed'))),
    );
    return () => {
      stale = true;
    };
  }, [url, t]);

  if (error) return <ErrorAlert error={error} />;
  if (!form) {
    return (
      <Card className="p-5">
        <LoadingBlock label={t('loading')} lines={6} />
      </Card>
    );
  }

  const look = form.webChat;
  // 传图片时可能还在改别的，所以在最新的内容上改
  const set = (patch: Partial<WebChatLook>) => setForm((old) => old && { ...old, webChat: { ...old.webChat, ...patch } });
  const { hours } = look;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (hours && !hours.days.length) return void toast.error(t('needDay'));
    setBusy(true);
    const website = look.website.trim();
    const body: WebChatForm = {
      ...form,
      webChat: {
        ...look,
        website: website && !/^https?:\/\//i.test(website) ? `https://${website}` : website,
        questions: [...new Set(look.questions.map((q) => q.trim()).filter(Boolean))],
        hours: hours && { ...hours, timezone: localTimeZone() },
      },
    };
    const result = await sendJson<WebChatForm>(url, 'PUT', body, t('saveFailed'));
    if (result) {
      setSaved(result);
      setForm(result);
      toast.success(t('saved'));
    }
    setBusy(false);
  };

  const input = (key: 'title' | 'subtitle' | 'phone' | 'email' | 'address' | 'website' | 'teaser' | 'launcherText' | 'botName' | 'placeholder', max: number, more: { type?: string; placeholder?: string; hint?: string } = {}) => (
    <div className="space-y-2">
      <Label htmlFor={`web-${key}`}>{t(`field.${key}`)}</Label>
      <Input id={`web-${key}`} type={more.type} inputMode={key === 'website' ? 'url' : undefined} maxLength={max} value={look[key]} placeholder={more.placeholder} onChange={(e) => set({ [key]: e.target.value })} />
      {more.hint ? <p className="text-xs text-muted-foreground">{more.hint}</p> : null}
    </div>
  );
  const choice = (key: 'theme' | 'corners' | 'size' | 'position', values: string[]) => (
    <div className="space-y-2">
      <p className="text-sm font-medium">{t(`field.${key}`)}</p>
      <Segmented label={t(`field.${key}`)} options={values.map((value) => ({ value, label: t(`${key}.${value}` as 'theme.light') }))} value={look[key] as string} onChange={(value) => set({ [key]: value })} />
    </div>
  );
  const offset = (key: 'offsetX' | 'offsetY', max: number) => (
    <div className="space-y-2">
      <Label htmlFor={`web-${key}`}>{t(`field.${key}`)}</Label>
      <Input id={`web-${key}`} type="number" inputMode="numeric" min={0} max={max} value={look[key]} onChange={(e) => set({ [key]: Math.min(max, Math.max(0, Math.round(Number(e.target.value) || 0))) })} />
    </div>
  );
  const shownLook = { ...look, title: look.title.trim() || bot.name, welcome: form.welcome, questions: look.questions.filter((q) => q.trim()) };
  const at = Date.now();

  return (
    <div className="space-y-6">
      <Install botId={bot.id} canEdit={canEdit} />
      <div className="xl:hidden">
        <Segmented label={t('show')} options={[{ value: 'edit', label: t('edit') }, { value: 'preview', label: t('preview') }]} value={show} onChange={setShow} />
      </div>
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_25rem] 3xl:grid-cols-[minmax(0,1fr)_30rem]">
        <form onSubmit={submit} className={cn('space-y-6', show === 'preview' && 'max-xl:hidden')}>
          <fieldset disabled={!canEdit || busy} className="grid min-w-0 items-start gap-6 2xl:grid-cols-2">
            <Group icon={Store} title={t('group.shop')} hint={t('group.shopHint')}>
              <PictureField botId={bot.id} label={t('field.logo')} value={look.logo} canUpload={canUseImages && canEdit} onChange={(logo) => set({ logo })} />
              {input('title', 40, { placeholder: bot.name })}
              {input('subtitle', 60, { placeholder: t('example.subtitle') })}
              <div className="space-y-2">
                <Label htmlFor="web-about">{t('field.about')}</Label>
                <Textarea id="web-about" rows={3} maxLength={500} value={look.about} placeholder={t('example.about')} onChange={(e) => set({ about: e.target.value })} />
              </div>
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-4">
                  <Label htmlFor="web-hours">{t('field.hours')}</Label>
                  <Switch id="web-hours" checked={Boolean(hours)} onCheckedChange={(on) => set({ hours: on ? { days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00', timezone: localTimeZone() } : undefined })} />
                </div>
                {hours ? (
                  <>
                    <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('field.hours')}>
                      {[1, 2, 3, 4, 5, 6, 0].map((d) => (
                        <button
                          key={d}
                          type="button"
                          aria-pressed={hours.days.includes(d)}
                          className="min-h-9 rounded-lg border border-border px-2.5 text-sm hover:border-primary-line focus-visible:outline-2 focus-visible:outline-ring aria-pressed:border-primary-line aria-pressed:bg-primary-soft aria-pressed:text-brand"
                          onClick={() => set({ hours: { ...hours, days: hours.days.includes(d) ? hours.days.filter((x) => x !== d) : [...hours.days, d].sort() } })}
                        >
                          {texts.days[String(d) as keyof WebChatTexts['days']]}
                        </button>
                      ))}
                    </div>
                    <div className="flex items-center gap-2">
                      <Input type="time" required className="w-32" aria-label={t('from')} value={hours.from} onChange={(e) => set({ hours: { ...hours, from: e.target.value } })} />
                      <span aria-hidden>–</span>
                      <Input type="time" required className="w-32" aria-label={t('until')} value={hours.to} onChange={(e) => set({ hours: { ...hours, to: e.target.value } })} />
                    </div>
                  </>
                ) : null}
              </div>
              <div className="grid gap-5 sm:grid-cols-2">
                {input('phone', 40, { type: 'tel' })}
                {input('email', 100, { type: 'email' })}
              </div>
              {input('address', 120)}
              {input('website', 300, { placeholder: 'https://' })}
            </Group>

              <Group icon={Bot} title={t('group.bot')}>
                <PictureField botId={bot.id} label={t('field.avatar')} value={look.avatar} canUpload={canUseImages && canEdit} onChange={(avatar) => set({ avatar })} />
                {input('botName', 20, { placeholder: t('example.botName') })}
                <div className="space-y-2">
                  <Label htmlFor="web-welcome">{t('field.welcome')}</Label>
                  <Textarea id="web-welcome" rows={3} maxLength={2000} value={form.welcome} placeholder={t('example.welcome')} onChange={(e) => setForm({ ...form, welcome: e.target.value })} />
                </div>
                <div className="space-y-2">
                  <p className="text-sm font-medium">{t('field.questions')}</p>
                  <ul className="space-y-2 empty:hidden">
                    {look.questions.map((question, i) => (
                      <li key={i} className="flex gap-2">
                        <Input id={`web-question-${i}`} aria-label={t('questionN', { n: i + 1 })} maxLength={MAX_QUESTION} value={question} placeholder={i === 0 ? t('example.question') : undefined} onChange={(e) => set({ questions: look.questions.with(i, e.target.value) })} />
                        <Button type="button" variant="ghost" size="icon" aria-label={t('removeQuestion', { n: i + 1 })} onClick={() => set({ questions: look.questions.toSpliced(i, 1) })}>
                          <X aria-hidden />
                        </Button>
                      </li>
                    ))}
                  </ul>
                  {look.questions.length < MAX_QUESTIONS ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        set({ questions: [...look.questions, ''] });
                        setTimeout(() => document.getElementById(`web-question-${look.questions.length}`)?.focus(), 0);
                      }}
                    >
                      <Plus aria-hidden />
                      {t('addQuestion')}
                    </Button>
                  ) : null}
                  <p className="text-xs text-muted-foreground">{t('questionsHint')}</p>
                </div>
                {input('placeholder', 40, { placeholder: texts.placeholder })}
                <div className="flex items-center justify-between gap-4">
                  <Label htmlFor="web-images">{t('field.allowImages')}</Label>
                  <Switch id="web-images" checked={look.allowImages} onCheckedChange={(allowImages) => set({ allowImages })} />
                </div>
              </Group>
              <Group icon={Palette} title={t('group.look')} className="2xl:col-span-2">
                <div className="grid gap-5 sm:grid-cols-2">
                <div className="space-y-2">
                  <p className="text-sm font-medium">{t('field.color')}</p>
                  <div className="flex flex-wrap items-center gap-2">
                    {COLORS.map((color) => (
                      <button
                        key={color}
                        type="button"
                        aria-label={color}
                        aria-pressed={look.color === color}
                        className="size-9 rounded-full border-2 border-card outline-2 outline-transparent focus-visible:outline-ring aria-pressed:outline-ring"
                        style={{ background: color }}
                        onClick={() => set({ color })}
                      />
                    ))}
                    <label className="flex min-h-9 items-center gap-2 rounded-lg border border-border px-2 text-sm">
                      <input type="color" className="size-6 cursor-pointer border-0 bg-transparent p-0" value={look.color} onChange={(e) => set({ color: e.target.value })} />
                      {t('otherColor')}
                    </label>
                  </div>
                </div>
                {choice('theme', ['light', 'dark', 'auto'])}
                {choice('corners', ['soft', 'round', 'square'])}
                {choice('size', ['small', 'medium', 'large'])}
                {choice('position', ['left', 'right'])}
                <div className="space-y-2">
                  <p className="text-sm font-medium">{t('field.icon')}</p>
                  <div className="flex gap-2">
                    {(['chat', 'headset', 'question'] as const).map((icon) => (
                      <button
                        key={icon}
                        type="button"
                        aria-label={t(`icon.${icon}`)}
                        aria-pressed={look.icon === icon}
                        className="flex size-11 items-center justify-center rounded-lg border border-border hover:border-primary-line focus-visible:outline-2 focus-visible:outline-ring aria-pressed:border-primary-line aria-pressed:bg-primary-soft aria-pressed:text-brand [&_svg]:size-6"
                        onClick={() => set({ icon })}
                      >
                        <LauncherIcon icon={icon} />
                      </button>
                    ))}
                  </div>
                </div>
                {input('launcherText', 12, { placeholder: t('example.launcherText') })}
                {input('teaser', 80, { placeholder: t('example.teaser'), hint: t('teaserHint') })}
                <div className="grid grid-cols-2 gap-5">
                  {offset('offsetX', 200)}
                  {offset('offsetY', 300)}
                </div>
                </div>
              </Group>
          </fieldset>
          <SaveBar dirty={canEdit && !same(form, saved)} busy={busy} onDiscard={() => setForm(saved)} />
        </form>

        <div className={cn('xl:sticky xl:top-4', show === 'edit' && 'max-xl:hidden')}>
          <div className="web-preview" data-position={look.position} data-size={look.size} data-corners={look.corners} style={lookStyle(look)} role="group" aria-label={t('preview')}>
            <div className="web-preview-window">
              <ChatWindow
                botId={bot.id}
                look={shownLook}
                texts={texts}
                locale={locale}
                mode="preview"
                sample={[
                  { id: 'a', by: 'visitor', text: t('sample.ask'), at: at - 60_000 },
                  { id: 'b', by: 'bot', text: t('sample.answer'), at: at - 50_000 },
                ]}
              />
            </div>
            {look.teaser ? <p className="web-preview-teaser">{look.teaser}</p> : null}
            <span className="web-preview-launcher">
              <LauncherIcon icon={look.icon} />
              {look.launcherText}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
