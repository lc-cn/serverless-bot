'use client';

import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { Clock, Globe, ImagePlus, Info, Loader2, Mail, MapPin, Phone, RotateCw, SendHorizontal, X } from 'lucide-react';
import { imagePath } from '@/lib/bots/reply-extras';
import { inkOn, isOpenNow } from '@/lib/webchat/look';
import type { PublicLook } from '@/lib/webchat/open-bot';
import type zhCN from '@/messages/zh-CN.json';
import { LauncherIcon } from './icons';
import { RichText } from './rich-text';
import { useWebChat, type Shown } from './use-web-chat';
import './webchat.css';

export type WebChatTexts = (typeof zhCN)['WebChat'];
type Mode = 'page' | 'embed' | 'preview';

/** 主色在界面上用到的变量 */
export const lookStyle = (look: Pick<PublicLook, 'color'>) => ({ '--wc-color': look.color, '--wc-ink': inkOn(look.color) }) as CSSProperties;

function Picture({ image, look, className }: { image?: string; look: PublicLook; className: string }) {
  return (
    <span className={className} aria-hidden>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {image ? <img src={imagePath(image)} alt="" /> : <LauncherIcon icon={look.icon} />}
    </span>
  );
}

/** 周一到周五写成一段，不连着的一天天列 */
export function daysText(days: number[], texts: WebChatTexts): string {
  const inWeek = [1, 2, 3, 4, 5, 6, 0].filter((d) => days.includes(d));
  if (inWeek.length === 7) return texts.everyDay;
  const at = inWeek.map((d) => (d + 6) % 7);
  const name = (d: number) => texts.days[String(d) as keyof WebChatTexts['days']];
  const inRow = at.every((x, i) => i === 0 || x === at[i - 1] + 1);
  return inRow && inWeek.length > 2 ? `${name(inWeek[0])}${texts.to}${name(inWeek.at(-1)!)}` : inWeek.map(name).join(texts.comma);
}

/** 商家信息；一项都没填时不显示 */
function About({ look, texts, open }: { look: PublicLook; texts: WebChatTexts; open: boolean | null }) {
  const { about, phone, email, address, website, hours } = look;
  return (
    <div className="wc-about">
      <div className="wc-about-head">
        <Picture image={look.logo} look={look} className="wc-logo" />
        <h2>{look.title}</h2>
        {look.subtitle ? <p>{look.subtitle}</p> : null}
      </div>
      {about ? <p className="wc-about-text">{about}</p> : null}
      <dl>
        {hours ? (
          <div>
            <dt><Clock aria-label={texts.hours} /></dt>
            <dd>
              {daysText(hours.days, texts)} {hours.from === hours.to ? texts.allDay : `${hours.from}–${hours.to}`}
              {open === null ? null : <span className="wc-open" data-open={open}>{open ? texts.open : texts.closed}</span>}
            </dd>
          </div>
        ) : null}
        {phone ? <div><dt><Phone aria-label={texts.phone} /></dt><dd><a href={`tel:${phone.replace(/[^\d+*#]/g, '')}`}>{phone}</a></dd></div> : null}
        {email ? <div><dt><Mail aria-label={texts.email} /></dt><dd><a href={`mailto:${email}`}>{email}</a></dd></div> : null}
        {address ? <div><dt><MapPin aria-label={texts.address} /></dt><dd>{address}</dd></div> : null}
        {website ? <div><dt><Globe aria-label={texts.website} /></dt><dd><a href={website} target="_blank" rel="noopener noreferrer">{website.replace(/^https?:\/\/|\/$/g, '')}</a></dd></div> : null}
      </dl>
    </div>
  );
}

function Bubble({ message, look, texts, clock, last, onSay, onRetry }: { message: Shown; look: PublicLook; texts: WebChatTexts; clock: string; last: boolean; onSay: (text: string) => void; onRetry: () => void }) {
  const { by, text, images, buttons, state } = message;
  const speaker = by === 'person' ? texts.person : by === 'bot' ? look.botName : '';
  return (
    <div className="wc-row" data-by={by}>
      {by === 'visitor' ? null : <Picture image={look.avatar ?? look.logo} look={look} className="wc-avatar" />}
      <div className="wc-said">
        {images?.map((image) => (
          <a key={image} href={image} target="_blank" rel="noopener noreferrer" className="wc-picture">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={image} alt={texts.image} onError={(e) => e.currentTarget.parentElement!.setAttribute('data-gone', '')} />
            <span>{texts.imageGone}</span>
          </a>
        ))}
        {text ? <p className="wc-bubble"><RichText text={text} /></p> : null}
        {buttons?.length ? (
          <div className="wc-chips">
            {buttons.map((b) =>
              b.url ? (
                <a key={b.text} href={b.url} target="_blank" rel="noopener noreferrer">{b.text}</a>
              ) : (
                <button key={b.text} type="button" onClick={() => onSay(b.text)}>{b.text}</button>
              ),
            )}
          </div>
        ) : null}
        {state === 'failed' ? (
          <button type="button" className="wc-retry" onClick={onRetry}>
            <RotateCw aria-hidden /> {texts.retry}
          </button>
        ) : last ? (
          <span className="wc-time">{speaker ? `${speaker} · ` : ''}{state === 'sending' ? texts.sending : clock}</span>
        ) : null}
      </div>
    </div>
  );
}

/** 聊天窗口。page 是单独打开的客服页，embed 放在客户网站的窗口里，preview 是设置时看效果的 */
export function ChatWindow({ botId, look, texts, locale, mode, sample = [] }: { botId: string; look: PublicLook; texts: WebChatTexts; locale: string; mode: Mode; sample?: Shown[] }) {
  const preview = mode === 'preview';
  const [open, setOpen] = useState(mode !== 'embed');
  const chat = useWebChat(botId, { active: !preview, open });
  const messages = preview ? sample : chat.messages;
  const [draft, setDraft] = useState('');
  const [about, setAbout] = useState(false);
  const [uploading, setUploading] = useState(false);
  /** 营业状态要在浏览器里算，和服务器上的时刻可能不同 */
  const [now, setNow] = useState<number | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  // 客户网站上的按钮告诉窗口打开了没有
  useEffect(() => {
    if (mode !== 'embed') return;
    const hear = (e: MessageEvent) => {
      if (e.source !== window.parent) return;
      if (e.data?.type === 'webchat:open') {
        setOpen(true);
        // 手机上一打开就弹键盘会挡住内容
        if (matchMedia('(pointer: fine)').matches) field.current?.focus();
      }
      if (e.data?.type === 'webchat:close') setOpen(false);
    };
    window.addEventListener('message', hear);
    window.parent.postMessage({ type: 'webchat:ready' }, '*');
    return () => window.removeEventListener('message', hear);
  }, [mode]);
  const { unread } = chat;
  useEffect(() => {
    if (mode === 'embed') window.parent.postMessage({ type: 'webchat:unread', count: open ? 0 : unread }, '*');
  }, [mode, open, unread]);
  const close = () => window.parent.postMessage({ type: 'webchat:hide' }, '*');

  const count = messages.length;
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [count, chat.typing, open, chat.ready]);
  useEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = 'auto';
    // 窗口还没打开时量不出高度
    if (el.scrollHeight) el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [draft, open]);

  const say = (text: string) => {
    if (!preview && text.trim()) chat.say(text.trim());
  };
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    say(draft);
    if (!preview) setDraft('');
  };
  const pick = async (picked: File | undefined) => {
    if (!picked || preview) return;
    setUploading(true);
    await chat.sendImage(picked);
    setUploading(false);
  };

  const openNow = now === null ? null : isOpenNow(look.hours, now);
  const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' });
  const day = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' });
  const hasAbout = Boolean(look.about || look.phone || look.email || look.address || look.website || look.hours);
  const greeting: Shown | null = look.welcome ? { id: 'welcome', by: 'bot', text: look.welcome, at: 0 } : null;
  /** 问过了就收起来，不占地方 */
  const questions = look.questions.length > 0 && chat.ready && (preview || !messages.some((m) => m.by === 'visitor')) && (
    <div className="wc-chips wc-questions">
      {look.questions.map((q) => (
        <button key={q} type="button" onClick={() => say(q)}>{q}</button>
      ))}
    </div>
  );
  const shown = greeting ? [greeting, ...messages] : messages;

  return (
    <div className="wc" data-mode={mode} data-theme={look.theme} data-corners={look.corners} style={lookStyle(look)} onKeyDown={(e) => e.key === 'Escape' && mode === 'embed' && close()}>
      {mode === 'page' ? (
        <aside className="wc-side">
          <About look={look} texts={texts} open={openNow} />
        </aside>
      ) : null}
      <section className="wc-main" aria-label={look.title}>
        <header className="wc-head">
          <Picture image={look.logo} look={look} className="wc-logo" />
          <div className="wc-name">
            <h1>{look.title}</h1>
            {look.subtitle || openNow !== null ? (
              <p>
                {openNow === null ? null : <span className="wc-dot" data-open={openNow} />}
                {[openNow === null ? '' : openNow ? texts.open : texts.closed, look.subtitle].filter(Boolean).join(' · ')}
              </p>
            ) : null}
          </div>
          {hasAbout ? (
            <button type="button" className="wc-icon wc-info" aria-label={texts.about} aria-expanded={about} title={texts.about} onClick={() => setAbout(!about)}>
              <Info aria-hidden />
            </button>
          ) : null}
          {mode === 'page' ? null : (
            <button type="button" className="wc-icon" aria-label={texts.close} title={texts.close} onClick={preview ? undefined : close}>
              <X aria-hidden />
            </button>
          )}
        </header>

        {about ? (
          <div className="wc-sheet">
            <About look={look} texts={texts} open={openNow} />
            <button type="button" className="wc-back" onClick={() => setAbout(false)}>{texts.back}</button>
          </div>
        ) : null}

        <div className="wc-list" ref={list} role="log" aria-label={texts.log} tabIndex={0}>
          {shown.map((m, i) => {
            const next = shown[i + 1];
            const newDay = m.at > 0 && (i === 0 || !shown[i - 1].at || day.format(shown[i - 1].at) !== day.format(m.at));
            const last = m.at > 0 && (!next || next.by !== m.by || next.at - m.at > 5 * 60_000);
            return (
              <div key={m.id} className="wc-item">
                {newDay && now !== null && day.format(m.at) !== day.format(now) ? <p className="wc-day">{day.format(m.at)}</p> : null}
                <Bubble message={m} look={look} texts={texts} clock={time.format(m.at)} last={last} onSay={say} onRetry={() => chat.retry(m)} />
                {m === greeting ? questions : null}
              </div>
            );
          })}
          {greeting ? null : questions}
          {chat.typing ? (
            <div className="wc-row" data-by="bot">
              <Picture image={look.avatar ?? look.logo} look={look} className="wc-avatar" />
              <p className="wc-bubble wc-typing" role="status" aria-label={texts.typing}><i /><i /><i /></p>
            </div>
          ) : null}
        </div>

        {chat.problem ? <p className="wc-problem" role="alert">{texts.problem[chat.problem]}</p> : null}
        <form className="wc-form" onSubmit={submit}>
          {look.allowImages ? (
            <>
              <button type="button" className="wc-icon" disabled={uploading} aria-label={texts.addImage} title={texts.addImage} onClick={() => !preview && file.current?.click()}>
                {uploading ? <Loader2 className="wc-spin" aria-hidden /> : <ImagePlus aria-hidden />}
              </button>
              <input
                ref={file}
                type="file"
                accept="image/*"
                hidden
                aria-label={texts.addImage}
                onChange={(e) => {
                  void pick(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            </>
          ) : null}
          <textarea
            ref={field}
            rows={1}
            maxLength={2000}
            value={draft}
            readOnly={preview}
            tabIndex={preview ? -1 : undefined}
            placeholder={look.placeholder || texts.placeholder}
            aria-label={look.placeholder || texts.placeholder}
            onChange={(e) => setDraft(e.target.value)}
            onPaste={(e) => {
              const image = look.allowImages && [...e.clipboardData.files].find((f) => f.type.startsWith('image/'));
              if (!image) return;
              e.preventDefault();
              void pick(image);
            }}
            onKeyDown={(e) => {
              // 选字时按回车不发送
              if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              submit();
            }}
          />
          <button type="submit" className="wc-send" disabled={!preview && !draft.trim()} aria-label={texts.send} title={texts.send}>
            <SendHorizontal aria-hidden />
          </button>
        </form>
      </section>
    </div>
  );
}
