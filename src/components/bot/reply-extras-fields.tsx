'use client';

import { withHttps } from '@/lib/shared/with-https';
import { useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { ExternalLink, ImagePlus, Loader2, SquareMousePointer, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { canSendExtras } from '@/lib/bots/platform-abilities';
import { imagePath, MAX_BUTTONS, MAX_BUTTON_TEXT, type ReplyButton, type ReplyExtras } from '@/lib/bots/reply-extras';
import { uploadReplyImage } from '@/lib/http/upload-image';
import { cn } from '@/lib/shared/utils';

/** 「图片」「3 个按钮」，写在列表里的内容后面 */
export function useExtrasText() {
  const t = useTranslations('ReplyExtras');
  return (extras: ReplyExtras | undefined) =>
    [extras?.image ? t('image') : '', extras?.buttons?.length ? t('buttons', { count: extras.buttons.length }) : ''].filter(Boolean).join(t('and'));
}

/** 回复里带的图片和按钮。平时只有两个小按钮，加了才展开 */
export function ReplyExtrasFields({
  id,
  bot,
  value,
  onChange,
  canUseImages,
  disabled,
  unanswered,
  children,
}: {
  id: string;
  bot: { id: string; platform: string };
  value: ReplyExtras;
  onChange: (value: ReplyExtras) => void;
  canUseImages: boolean;
  disabled?: boolean;
  unanswered?: (text: string) => boolean;
  /** 和“加图片”排在一起的其他按钮 */
  children?: ReactNode;
}) {
  const t = useTranslations('ReplyExtras');
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  /** 传图片时可能还在改别的 */
  const latest = useRef(value);
  latest.current = value;
  const botNow = useRef(bot.id);
  botNow.current = bot.id;
  const buttons = value.buttons ?? [];
  const setButtons = (next: ReplyButton[]) => onChange({ ...value, buttons: next.length ? next : undefined });
  const setButton = (i: number, patch: Partial<ReplyButton>) => setButtons(buttons.with(i, { ...buttons[i], ...patch }));

  if (!canSendExtras(bot.platform)) return children ? <div className="flex flex-wrap gap-1">{children}</div> : null;

  const upload = async (picked: File | undefined) => {
    if (!picked) return;
    setBusy(true);
    try {
      const image = await uploadReplyImage(bot.id, picked, { unreadable: t('unreadable'), failed: t('uploadFailed') });
      // 传的时候换了机器人，这张图片是存在原来那个下面的
      if (botNow.current === bot.id) onChange({ ...latest.current, image });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t('uploadFailed'));
    }
    setBusy(false);
  };
  const addButton = () => {
    setButtons([...buttons, { text: '' }]);
    setTimeout(() => {
      const field = document.getElementById(`${id}-button-${buttons.length}`);
      field?.focus({ preventScroll: true });
      // 弹窗底部的保存会盖住刚好露出来的一行
      field?.scrollIntoView({ block: 'center' });
    }, 0);
  };
  const lonely = unanswered ? buttons.filter((b) => b.url === undefined && b.text.trim() && unanswered(b.text)) : [];
  const platformHint = bot.platform === 'qq' || bot.platform === 'wechat_mp' ? t(`platform.${bot.platform}`) : '';

  return (
    <div className="space-y-3">
      {value.image ? (
        <div className="relative w-fit">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={imagePath(value.image)} alt={t('image')} className="max-h-40 max-w-full rounded-lg border border-border" />
          {disabled ? null : (
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              className="absolute right-1.5 top-1.5 bg-card"
              aria-label={t('removeImage')}
              onClick={() => onChange({ ...value, image: undefined })}
            >
              <X />
            </Button>
          )}
        </div>
      ) : null}
      {buttons.length ? (
        <div className="space-y-2">
          <p className="text-sm font-medium">{t('buttonsLabel')}</p>
          <ul className="space-y-2">
            {buttons.map((button, i) => (
              <li key={i} className="flex items-start gap-2">
                <div className="flex min-w-0 flex-1 flex-wrap gap-2">
                  <Input
                    id={`${id}-button-${i}`}
                    className="min-w-0 flex-1 basis-36"
                    aria-label={t('buttonN', { n: i + 1 })}
                    maxLength={MAX_BUTTON_TEXT}
                    value={button.text}
                    placeholder={i === 0 ? t('buttonPlaceholder') : undefined}
                    onChange={(e) => setButton(i, { text: e.target.value })}
                  />
                  <Select value={button.url === undefined ? 'say' : 'open'} disabled={disabled} onValueChange={(x) => setButton(i, { url: x === 'open' ? '' : undefined })}>
                    <SelectTrigger className="min-w-0 flex-1 basis-36" aria-label={t('onClick', { n: i + 1 })}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="say">{t('say')}</SelectItem>
                      <SelectItem value="open">{t('open')}</SelectItem>
                    </SelectContent>
                  </Select>
                  {button.url === undefined ? null : (
                    <Input
                      type="url"
                      inputMode="url"
                      className="basis-full"
                      aria-label={t('url', { n: i + 1 })}
                      maxLength={500}
                      value={button.url}
                      placeholder="https://"
                      onChange={(e) => setButton(i, { url: e.target.value })}
                      onBlur={() => setButton(i, { url: withHttps(button.url!) })}
                    />
                  )}
                </div>
                {disabled ? null : (
                  <Button type="button" variant="ghost" size="icon" aria-label={t('removeButton', { n: i + 1 })} onClick={() => setButtons(buttons.toSpliced(i, 1))}>
                    <X className="size-4" />
                  </Button>
                )}
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">
            {buttons.some((b) => b.url === undefined) ? t('sayHint') : null} {platformHint}
          </p>
          {lonely.length ? <p className="text-xs text-warning">{t('unanswered', { words: lonely.map((b) => t('quoted', { text: b.text.trim() })).join('') })}</p> : null}
        </div>
      ) : null}
      {disabled ? null : (
        <div className="-mx-2 flex flex-wrap gap-x-1">
          {children}
          {value.image || !canUseImages ? null : (
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => file.current?.click()}>
              {busy ? <Loader2 className="animate-spin" aria-hidden /> : <ImagePlus aria-hidden />}
              {t(busy ? 'uploading' : 'addImage')}
            </Button>
          )}
          {buttons.length < MAX_BUTTONS ? (
            <Button type="button" variant="ghost" size="sm" onClick={addButton}>
              <SquareMousePointer aria-hidden />
              {t('addButton')}
            </Button>
          ) : null}
          <input
            ref={file}
            type="file"
            accept="image/*"
            className="hidden"
            aria-label={t('addImage')}
            onChange={(e) => {
              void upload(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </div>
      )}
    </div>
  );
}

/** 试一试里看到的图片和按钮，按钮能点 */
export function SentExtras({ image, buttons, disabled, onSay, children, className }: { image?: string; buttons?: ReplyButton[]; disabled?: boolean; onSay: (text: string) => void; children: ReactNode; className?: string }) {
  const t = useTranslations('ReplyExtras');
  const chip = 'flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-primary-line bg-card px-3 py-1.5 text-[13px] text-brand hover:bg-primary-soft focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60';
  if (!image && !buttons?.length) return children;
  return (
    <div className={cn('ml-auto flex w-fit max-w-[85%] flex-col items-stretch gap-1.5', className)}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {image ? <img src={image.replace(/^https?:\/\/[^/]+/, '')} alt={t('image')} className="max-h-60 self-end rounded-xl border border-primary-line object-contain" /> : null}
      {children}
      {buttons?.length ? (
        <div className="flex flex-wrap justify-end gap-1.5">
          {buttons.map(({ text, url }) =>
            url ? (
              <a key={text} href={url} target="_blank" rel="noreferrer" className={chip}>
                {text}
                <ExternalLink className="size-3.5" aria-hidden />
              </a>
            ) : (
              <button key={text} type="button" disabled={disabled} className={chip} onClick={() => onSay(text)}>
                {text}
              </button>
            ),
          )}
        </div>
      ) : null}
    </div>
  );
}
