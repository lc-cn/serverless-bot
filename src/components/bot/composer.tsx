'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Loader2, SendHorizontal, Sparkles, Undo2, Zap } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { Phrase, PhraseInput } from '@/lib/customers/phrases';
import { blanksIn, fillName } from '@/lib/customers/text';
import { errorText } from '@/lib/http/api-wire-error';
import { cn } from '@/lib/shared/utils';
import { optionId, PhraseDialog, PhraseMenu, sortByGroup, type Editing } from './phrases';
import type { Phrases } from './use-customer';

type Draft = { source: string | null; unsure: boolean };
type Unsent = {
  text: string;
  /** 话术和拟的回复带进来的空，没填就不能发；自己打的【】不管 */
  blanks: string[];
  /** 正文是 AI 拟的 */
  draft: Draft | null;
  /** 用拟的回复以前，自己写了什么 */
  before: Pick<Unsent, 'text' | 'blanks'>;
};
const EMPTY: Unsent = { text: '', blanks: [], draft: null, before: { text: '', blanks: [] } };

/** 写到一半的话，切到别的会话或刷新后还在；关掉这个标签页就没有了 */
const STORE = 'unsent-replies';
let unsent: Map<string, Unsent> | null = null;
const drafts = () => {
  if (unsent) return unsent;
  try {
    unsent = new Map(JSON.parse(sessionStorage.getItem(STORE) ?? '[]') as [string, Unsent][]);
  } catch {
    unsent = new Map();
  }
  return unsent;
};
const remember = (key: string, value: Unsent) => {
  if (value.text) drafts().set(key, value);
  else drafts().delete(key);
  try {
    sessionStorage.setItem(STORE, JSON.stringify([...drafts()]));
  } catch {
    // 浏览器不让存时，不刷新就还在
  }
};
const keyOf = (botId: string, peer: { type: string; id: string }) => `${botId}:${peer.type}:${peer.id}`;
export const unsentText = (botId: string, peer: { type: string; id: string }) => drafts().get(keyOf(botId, peer))?.text.trim();

/** 一次能改写的字数，和 /api/chat/draft 一致 */
const MAX_REWRITE = 4000;

/** 回复框：话术、让 AI 拟一条、发送 */
export function Composer({
  botId,
  peer,
  phrases,
  callName,
  hint,
  autoFocus,
  offer,
  onSend,
}: {
  botId: string;
  peer: { type: 'contact' | 'group'; id: string; name: string };
  phrases: Phrases;
  /** 放进话术里的称呼，不知道时为空 */
  callName: string;
  /** 输入框下面平时显示的话 */
  hint: string | null;
  /** 打开会话后直接能打字 */
  autoFocus: boolean;
  /** 从别处放进来的话，每次都是新的对象；已经写了一半的接在后面 */
  offer: { text: string } | null;
  /** 返回有没有发出去 */
  onSend: (text: string) => Promise<boolean>;
}) {
  const t = useTranslations('Composer');
  const p = useTranslations('Phrases');
  const menuId = useId();
  const key = keyOf(botId, peer);
  const [now, setNow] = useState(EMPTY);
  // 服务器上没有写了一半的话，第一次渲染要和它一样，紧接着再放进来
  useLayoutEffect(() => setNow(drafts().get(key) ?? EMPTY), [key]);
  const { text, blanks, draft } = now;
  const [sending, setSending] = useState(false);
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [writing, setWriting] = useState(false);
  const [warning, setWarning] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  /** 还在这个会话里 */
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  /** 放进文字以后光标或选区停在哪里 */
  const caret = useRef<[number, number] | null>(null);

  const change = (next: Partial<Unsent>) => {
    const all = { ...now, ...next };
    // 清空后从头写，和刚才拟的没有关系了
    const kept = all.text ? all : EMPTY;
    remember(key, kept);
    setNow(kept);
  };
  useEffect(() => {
    // 触屏上会弹出键盘，挡住对话
    if (autoFocus && !window.matchMedia('(pointer: coarse)').matches) box.current?.focus();
  }, [autoFocus]);
  // 跟着内容长高
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
    if (caret.current) {
      el.focus();
      el.setSelectionRange(...caret.current);
      caret.current = null;
    }
  }, [text]);

  const slash = text.startsWith('/');
  const words = slash ? text.slice(1).trim().toLowerCase() : '';
  const shown = sortByGroup(phrases.phrases ?? []).filter((x) => !words || [x.title, x.group, x.content].some((s) => s.toLowerCase().includes(words)));
  const at = Math.min(index, shown.length - 1);

  /** 放进输入框，选中第一个要填的空 */
  const put = (next: string, added = next, from = 0, rest: Partial<Unsent> = {}) => {
    const [blank] = blanksIn(added);
    const start = from + (blank ? added.indexOf(blank) : added.length);
    caret.current = [start, start + (blank?.length ?? 0)];
    if (next === text) box.current?.setSelectionRange(...caret.current);
    change({ ...rest, text: next, blanks: [...(rest.blanks ?? blanks), ...blanksIn(added)] });
    setWarning('');
  };
  const offered = useRef(offer);
  useEffect(() => {
    if (!offer || offered.current === offer) return;
    offered.current = offer;
    const written = slash ? '' : text.trimEnd();
    const next = written ? `${written}\n${offer.text}` : offer.text;
    caret.current = [next.length, next.length];
    change({ text: next });
    // 只在放进来的那一刻接上
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offer]);
  const pick = (phrase: Phrase) => {
    const added = fillName(phrase.content, callName);
    const el = box.current!;
    // 已经写了别的话时，插在光标那里
    if (slash || !text.trim()) put(added, added, 0, EMPTY);
    else put(text.slice(0, el.selectionStart) + added + text.slice(el.selectionEnd), added, el.selectionStart);
    setOpen(false);
  };
  const manage = (next: Editing) => {
    setOpen(false);
    if (slash) change(EMPTY);
    setEditing(next);
  };
  const starters = () => phrases.add(p.raw('starterList') as PhraseInput[]);

  const askAi = async (style?: 'shorter' | 'longer') => {
    setOpen(false);
    setWarning('');
    setWriting(true);
    const started = text;
    const res = await fetch('/api/chat/draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bot_id: botId, peer_id: peer.id, peer_type: peer.type, call_name: callName || undefined, ...(style && { style, previous: text }) }),
    }).catch(() => null);
    const data = await res?.json().catch(() => null);
    setWriting(false);
    if (!res?.ok || !data) return void toast.error(errorText(data, t('draftFailed')));
    put(data.text, data.text, 0, {
      blanks: [],
      draft: { source: data.source, unsure: data.unsure },
      before: draft ? now.before : slash ? EMPTY.before : { text: started, blanks },
    });
  };
  const undo = () => {
    caret.current = [now.before.text.length, now.before.text.length];
    change({ ...EMPTY, ...now.before });
  };

  const send = async () => {
    const say = text.trim();
    if (!say || sending || writing) return;
    // 把字删掉只剩括号的也算没填
    const left = blanks.find((x) => text.includes(x)) ?? (blanks.length > 0 ? /【\s*】/.exec(text)?.[0] : undefined);
    if (left) {
      const name = left.slice(1, -1).trim();
      setWarning(name ? t('blankLeft', { name }) : t('blankEmpty'));
      box.current?.focus();
      box.current?.setSelectionRange(text.indexOf(left), text.indexOf(left) + left.length);
      return;
    }
    setSending(true);
    // 等的时候切走再回来，不能看着像还没发
    remember(key, EMPTY);
    const done = await onSend(say);
    if (!here.current) {
      // 已经切到别处，出错提示看不到，也不能动后来写的字
      if (done) return;
      if (!drafts().has(key)) remember(key, now);
      toast.error(t('sendLost', { name: peer.name }), { description: say, duration: 10_000 });
      return;
    }
    if (done) {
      change(EMPTY);
      setWarning('');
    } else remember(key, now);
    setSending(false);
    box.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    // 正在用输入法选字
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (open) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        return;
      }
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && shown.length > 0) {
        e.preventDefault();
        setIndex((at + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length);
        return;
      }
      if (e.key === 'Enter' && shown[at]) {
        e.preventDefault();
        pick(shown[at]);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  };

  const note = warning || hint;
  return (
    <div
      ref={wrap}
      className="relative"
      onBlur={(e) => {
        if (!wrap.current?.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      {open && phrases.phrases ? (
        <PhraseMenu
          id={menuId}
          phrases={shown}
          total={phrases.phrases.length}
          index={at}
          callName={callName}
          canManage={phrases.canManage}
          canSave={phrases.canManage && !slash && Boolean(text.trim())}
          onPick={pick}
          onPoint={setIndex}
          onSave={() => manage({ alone: true, phrase: { group: '', title: '', content: text.trim() } })}
          onManage={() => manage('list')}
          onStarters={starters}
        />
      ) : null}
      <div className="overflow-hidden rounded-xl border border-input bg-card focus-within:border-ring focus-within:ring-1 focus-within:ring-ring">
        {draft ? (
          <div className={cn('flex flex-wrap items-center gap-x-1 border-b border-border py-1 pl-3 pr-1 text-[13px]', draft.unsure ? 'bg-warning-soft text-warning' : 'bg-primary-soft text-brand')}>
            <p className="min-w-40 flex-1 py-1 pr-2">{draft.unsure ? t('draftUnsure') : draft.source ? t('draftFrom', { name: draft.source }) : t('drafted')}</p>
            <span className="ml-auto flex shrink-0">
            <Button type="button" variant="ghost" size="sm" disabled={writing || sending || !text.trim() || text.length > MAX_REWRITE} onClick={() => void askAi('shorter')}>
              {t('shorter')}
            </Button>
            <Button type="button" variant="ghost" size="sm" disabled={writing || sending || !text.trim() || text.length > MAX_REWRITE} onClick={() => void askAi('longer')}>
              {t('longer')}
            </Button>
            <Button type="button" variant="ghost" size="sm" disabled={writing || sending} onClick={undo}>
              <Undo2 aria-hidden />
              {t('undo')}
            </Button>
            </span>
          </div>
        ) : null}
        <textarea
          ref={box}
          rows={1}
          value={text}
          readOnly={writing || sending}
          enterKeyHint="send"
          role="combobox"
          aria-label={t('placeholder', { name: peer.name })}
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          aria-activedescendant={open && shown[at] ? optionId(menuId, at) : undefined}
          placeholder={writing ? t('writing') : t('placeholder', { name: peer.name })}
          className="block max-h-44 min-h-11 w-full resize-none overflow-y-auto border-0 bg-transparent px-3 pb-1 pt-2.5 text-sm outline-none placeholder:text-muted-foreground pointer-coarse:text-base short:max-h-20"
          onChange={(e) => {
            const next = e.target.value;
            change({ text: next });
            setWarning('');
            setIndex(0);
            // 打 / 找话术；删掉 / 就收起
            if (next.startsWith('/')) setOpen(true);
            else if (slash) setOpen(false);
          }}
          onKeyDown={onKeyDown}
        />
        <div className="flex items-center gap-0.5 p-1.5 pt-0 max-[27rem]:[&_button]:px-2 max-[23rem]:[&_svg]:hidden">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-muted-foreground"
            aria-expanded={open}
            title={t('phrasesHint')}
            disabled={sending}
            onClick={() => {
              setIndex(0);
              setOpen(!open);
              box.current?.focus();
            }}
          >
            <Zap aria-hidden />
            {t('phrases')}
          </Button>
          {phrases.canAskAi ? (
            <Button type="button" variant="ghost" size="sm" className="text-muted-foreground" disabled={writing || sending} onClick={() => void askAi()}>
              {writing ? <Loader2 className="animate-spin" aria-hidden /> : <Sparkles aria-hidden />}
              {writing ? t('writing') : t('draft')}
            </Button>
          ) : null}
          <Button type="button" size="sm" className="ml-auto" disabled={sending || writing || !text.trim()} onClick={() => void send()}>
            {sending ? <Loader2 className="animate-spin" aria-hidden /> : <SendHorizontal aria-hidden />}
            {t('send')}
          </Button>
        </div>
      </div>
      {note ? (
        <p role={warning ? 'alert' : undefined} className={cn('mt-1.5 text-xs text-muted-foreground', warning ? 'text-warning' : 'short:hidden')}>
          {note}
        </p>
      ) : null}
      <PhraseDialog phrases={phrases} editing={editing} onEditing={(next) => {
          setEditing(next);
          // 关掉以后接着打字
          if (!next) setTimeout(() => box.current?.focus());
        }} />
    </div>
  );
}
