import { useTranslations } from 'next-intl';
import { Bell, Bot, CalendarClock, Clock, ClipboardList, GitFork, Globe, MessageCircle, MessageSquare, UserPlus, UserRound, type LucideIcon } from 'lucide-react';
import { useExtrasText } from '@/components/bot/reply-extras-fields';
import { localTimeZone } from '@/lib/shared/time-zone';
import type { AskItem } from '@/lib/customers/ask';
import type { CanvasEvent, NodeData, StepKind } from '@/lib/canvas/graph';

export type Tone = 'brand' | 'warning' | 'success' | 'plain' | 'solid';
export const TONE_CLASS: Record<Tone, string> = {
  brand: 'bg-primary-soft text-brand',
  warning: 'bg-warning-soft text-warning',
  success: 'bg-success-soft text-success',
  plain: 'bg-muted text-muted-foreground',
  solid: 'bg-primary text-primary-foreground',
};

export const KINDS: Record<StepKind, { icon: LucideIcon; tone: Tone }> = {
  reply: { icon: MessageSquare, tone: 'brand' },
  ai: { icon: Bot, tone: 'brand' },
  ask: { icon: ClipboardList, tone: 'brand' },
  check: { icon: GitFork, tone: 'warning' },
  human: { icon: UserRound, tone: 'success' },
  notify: { icon: Bell, tone: 'success' },
  fetch: { icon: Globe, tone: 'success' },
  wait: { icon: Clock, tone: 'plain' },
};
export const EVENTS: Record<CanvasEvent, LucideIcon> = { message: MessageCircle, join: UserPlus, time: CalendarClock };

/** 左侧菜单的分组 */
export const GROUPS = [
  { key: 'answer', kinds: ['reply', 'ai', 'ask'] },
  { key: 'decide', kinds: ['check', 'wait'] },
  { key: 'act', kinds: ['human', 'notify', 'fetch'] },
] as const satisfies { key: string; kinds: StepKind[] }[];

export const lookOf = (data: NodeData): { icon: LucideIcon; tone: Tone } =>
  data.kind === 'start' ? { icon: EVENTS[data.event], tone: 'solid' } : KINDS[data.kind];

export const NOBODY = { type: 'private' as const, id: '', name: '' };
/** note：转给别人时默认写的内容 */
export type Tags = { name: string; message: string; note: string };

export function newStep(kind: StepKind, defaults: { modelId: string; prompt: string; tags: Tags; asks: AskItem[] }): NodeData {
  switch (kind) {
    case 'reply':
      return { kind, texts: [''] };
    case 'ai':
      return { kind, prompt: defaults.prompt, modelId: defaults.modelId };
    case 'ask':
      return { kind, items: defaults.asks };
    case 'check':
      return { kind, words: [] };
    case 'notify':
      return { kind, to: NOBODY, text: defaults.tags.note };
    case 'human':
      return { kind, to: NOBODY };
    case 'fetch':
      return { kind, url: '' };
    case 'wait':
      return { kind, seconds: 3 };
  }
}

export const newStart = (event: CanvasEvent, words: string[] = []): Extract<NodeData, { kind: 'start' }> => ({
  kind: 'start',
  event,
  words,
  where: 'all',
  at: { repeat: 'daily', time: '09:00', weekday: 1, day: 1 },
  timezone: localTimeZone(),
  to: NOBODY,
});

/** 输入框里几个词之间的分隔 */
export const useJoinWords = () => {
  const separator = useTranslations('Canvas')('comma');
  return (words: string[]) => words.join(separator);
};

/** 写在内容里的 {名字}、{原话} */
export function useTags(): Tags {
  const t = useTranslations('Canvas.tag');
  const [name, message] = [`{${t('name')}}`, `{${t('message')}}`];
  return { name, message, note: `${name}${t('colon')}${message}` };
}

/** 卡片上的名称和一句话说明；没填好时 text 为空 */
export function useDescribe() {
  const t = useTranslations('Canvas');
  const s = useTranslations('Dashboard.schedule');
  const extrasText = useExtrasText();
  const list = (words: string[]) => words.map((word) => t('quoted', { word })).join(t('or'));
  return (data: NodeData): { label: string; text: string } => {
    if (data.kind === 'start') {
      const { event, words, where, at } = data;
      const place = where === 'all' ? '' : t(`wherePrefix.${where}`);
      const day = at.repeat === 'weekly' ? s(`weekday.${at.weekday as 0}`) : at.repeat === 'monthly' ? s('dayN', { day: at.day }) : '';
      const text =
        event === 'message'
          ? place + (words.length ? t('startWords', { words: list(words) }) : t('startAny'))
          : event === 'join'
            ? t('startJoin')
            : at.repeat === 'hourly'
              ? t('startHourly', { minute: Number(at.time.slice(3)) })
              : [s(`preset.${at.repeat}`), day, at.time].filter(Boolean).join(' ');
      return { label: t(`event.${event}`), text: text.charAt(0).toUpperCase() + text.slice(1) };
    }
    const label = t(`kind.${data.kind}.label`);
    switch (data.kind) {
      case 'reply': {
        const texts = data.texts.filter((x) => x.trim());
        const text = texts.length > 1 ? t('randomOf', { count: texts.length, text: texts[0] }) : (texts[0] ?? '');
        const extras = extrasText(data.extras);
        return { label, text: text && extras ? t('withExtras', { text, extras }) : data.extras?.image ? extras : text };
      }
      case 'ai':
        return { label, text: data.prompt.trim() || t('noPrompt') };
      case 'ask':
        return { label, text: data.items.length ? t('askFor', { items: data.items.map((x) => x.label.trim()).filter(Boolean).join(t('comma')) }) : '' };
      case 'check':
        return { label, text: data.words.length ? t('checkWords', { words: list(data.words) }) : '' };
      case 'notify':
        return { label, text: data.to.id ? t('notifyTo', { name: data.to.name || data.to.id }) : '' };
      case 'human':
        return { label, text: data.to.id ? t('humanTo', { name: data.to.name || data.to.id }) : t('humanHere') };
      case 'fetch':
        return { label, text: data.url.trim() };
      case 'wait':
        return { label, text: t('waitFor', { seconds: data.seconds }) };
    }
  };
}
