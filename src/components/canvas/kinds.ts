import { useTranslations } from 'next-intl';
import {
  Ban, Bell, Bot, CalendarClock, Clock, ClipboardList, DoorOpen, Forward, GitFork, Globe, HeartHandshake, Hourglass, MessageCircle, MessageSquare, PanelBottom,
  Tag, TextSelect, Trash2, UserCheck, UserMinus, UserPlus, UserRound, UserRoundX, UserRoundCheck, type LucideIcon,
} from 'lucide-react';
import { useExtrasText } from '@/components/bot/reply-extras-fields';
import { daysOf } from '@/lib/shared/schedule-time';
import { localTimeZone } from '@/lib/shared/time-zone';
import type { AskItem } from '@/lib/customers/ask';
import type { CanvasEvent, CheckBy, CheckData, NodeData, StepKind } from '@/lib/canvas/graph';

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
  later: { icon: Hourglass, tone: 'plain' },
  approve: { icon: UserCheck, tone: 'success' },
  pick: { icon: TextSelect, tone: 'plain' },
  tag: { icon: Tag, tone: 'success' },
  forward: { icon: Forward, tone: 'success' },
  recall: { icon: Trash2, tone: 'success' },
  moderate: { icon: Ban, tone: 'success' },
};
export const EVENT_ICONS: Record<CanvasEvent, LucideIcon> = {
  message: MessageCircle,
  follow: HeartHandshake,
  join: UserPlus,
  time: CalendarClock,
  request: UserRoundCheck,
  menu: PanelBottom,
  leave: UserMinus,
  added: DoorOpen,
  unfollow: UserRoundX,
};

/** 加一步时的分组；more 平时收起来 */
export const GROUPS = [
  { key: 'answer', kinds: ['reply', 'ai', 'ask'] },
  { key: 'decide', kinds: ['check', 'wait', 'later'] },
  { key: 'act', kinds: ['approve', 'human', 'notify', 'fetch'] },
  { key: 'more', kinds: ['pick', 'tag', 'forward', 'recall', 'moderate'] },
] as const satisfies { key: string; kinds: StepKind[] }[];

export const lookOf = (data: NodeData): { icon: LucideIcon; tone: Tone } =>
  data.kind === 'start' ? { icon: EVENT_ICONS[data.event], tone: 'solid' } : KINDS[data.kind];

export const NOBODY = { type: 'private' as const, id: '', name: '' };
/** note：转给别人时默认写的内容 */
export type Tags = { name: string; message: string; group: string; date: string; time: string; note: string };
export const WORK_HOURS = { from: '09:00', to: '18:00', days: [1, 2, 3, 4, 5] };
/** 换成看别的时，先填好常用的 */
export const newCheck = (by: CheckBy): CheckData => ({
  kind: 'check',
  by,
  words: [],
  ...(by === 'hours' ? { hours: WORK_HOURS } : {}),
  ...(by === 'media' ? { media: ['image'] } : {}),
});

export type StepDefaults = { modelId: string; prompt: string; tags: Tags; asks: AskItem[]; by: CheckBy; /** 取出一段时起的名称 */ pickName: string; /** 没有人能收到，写好的只能先记下 */ keepAs?: string };
export function newStep(kind: StepKind, defaults: StepDefaults): NodeData {
  switch (kind) {
    case 'reply':
      return { kind, texts: [''] };
    case 'ai':
      return { kind, prompt: defaults.prompt, modelId: defaults.modelId, save: defaults.keepAs };
    case 'ask':
      return { kind, items: defaults.asks };
    case 'check':
      return newCheck(defaults.by);
    case 'notify':
      return { kind, to: NOBODY, text: defaults.tags.note };
    case 'human':
      return { kind, to: NOBODY };
    case 'fetch':
      return { kind, url: '', save: defaults.keepAs };
    case 'wait':
      return { kind, seconds: 3 };
    case 'later':
      return { kind, amount: 1, unit: 'day', keeps: false };
    case 'approve':
      return { kind, accept: true, reason: '' };
    case 'pick':
      return { kind, what: 'number', pattern: '', name: defaults.pickName };
    case 'tag':
      return { kind, op: 'add', tag: '' };
    case 'forward':
      return { kind, to: NOBODY };
    case 'recall':
      return { kind };
    case 'moderate':
      return { kind, remove: false, minutes: 10 };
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

/** 写在内容里的 {名字}、{原话}，运行时换成真的 */
export function useTags(): Tags {
  const t = useTranslations('Canvas.tag');
  const [name, message, group, date, time] = (['name', 'message', 'group', 'date', 'time'] as const).map((key) => `{${t(key)}}`);
  return { name, message, group, date, time, note: `${name}${t('colon')}${message}` };
}

/** 卡片上的名称和一句话说明；没填好时 text 为空 */
export function useDescribe() {
  const t = useTranslations('Canvas');
  const s = useTranslations('Dashboard.schedule');
  const extrasText = useExtrasText();
  const list = (words: string[]) => words.map((word) => t('quoted', { word })).join(t('or'));
  const muteTime = (minutes: number) => (minutes % 1440 === 0 ? t('days', { count: minutes / 1440 }) : minutes % 60 === 0 ? t('hours', { count: minutes / 60 }) : t('minutes', { count: minutes }));
  const checkText = (d: CheckData): string => {
    switch (d.by ?? 'words') {
      case 'words':
        return d.words.length ? t(`checkMatch.${d.match ?? 'contains'}`, { words: list(d.words) }) : '';
      case 'media':
        return t('checkText.media', { kinds: (d.media ?? []).map((x) => t(`media.${x}`)).join(t('or')) });
      case 'hours': {
        const { from, to, days } = d.hours ?? WORK_HOURS;
        // 连着三天以上写成“周一到周六”，周日排在最后
        const order = days.map((x) => x || 7).sort((a, b) => a - b);
        const name = (x: number) => s(`weekday.${(x % 7) as 0}`);
        const isRun = order.length > 2 && order.at(-1)! - order[0] === order.length - 1;
        const which = days.length === 7 ? t('everyDay') : isRun ? t('dayRange', { from: name(order[0]), to: name(order.at(-1)!) }) : order.map(name).join(t('comma'));
        return t('checkText.hours', { days: which, from, to });
      }
      case 'people':
        return t('checkText.people', { names: (d.people ?? []).map((p) => p.name || p.id).join(t('or')) });
      case 'place':
        return t('checkText.place');
      case 'role':
        return t('checkText.role');
      case 'tag':
        return t('checkText.tag', { tag: d.tag ?? '' });
      case 'value':
        return d.value ? t(`valueText.${d.value.op}`, { name: d.value.name, to: d.value.to }) : '';
    }
  };
  return (data: NodeData): { label: string; text: string } => {
    if (data.kind === 'start') {
      const { event, words, where, at, match = 'contains', people } = data;
      const place = where === 'all' ? '' : t(`wherePrefix.${where}`);
      const whom = people?.length ? t('onlyFor', { names: people.map((p) => p.name || p.id).join(t('comma')) }) : '';
      const day = at.repeat === 'weekly' ? daysOf(at).map((x) => s(`weekday.${x as 0}`)).join(s('comma')) : at.repeat === 'monthly' ? s('dayN', { day: at.day }) : '';
      const text =
        event === 'message'
          ? place + whom + (words.length ? t(`startMatch.${match}`, { words: list(words) }) : t('startAny'))
          : event === 'menu' && words.length
            ? t('startMenu', { words: list(words) })
          : event !== 'time'
            ? whom + t(`startText.${event}`)
            : at.repeat === 'hourly'
              ? t('startHourly', { minute: Number(at.time.slice(3)) })
              : at.repeat === 'once' ? [at.date, at.time].filter(Boolean).join(' ') : [s(`preset.${at.repeat}`), day, at.time].filter(Boolean).join(' ');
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
        return { label, text: data.save?.trim() ? t('keepAs', { name: data.save }) : data.prompt.trim() || t('noPrompt') };
      case 'ask':
        return { label, text: data.items.length ? t('askFor', { items: data.items.map((x) => x.label.trim()).filter(Boolean).join(t('comma')) }) : '' };
      case 'check':
        return { label, text: checkText(data) };
      case 'notify':
        return { label, text: data.to.id ? t('notifyTo', { name: data.to.name || data.to.id }) : '' };
      case 'human':
        return { label, text: data.to.id ? t('humanTo', { name: data.to.name || data.to.id }) : t('humanHere') };
      case 'fetch':
        return { label, text: data.save?.trim() && data.url.trim() ? t('keepAs', { name: data.save }) : data.url.trim() };
      case 'wait':
        return { label, text: t('waitFor', { seconds: data.seconds }) };
      case 'later':
        return { label, text: t(data.keeps ? 'laterKeeps' : 'laterStops', { time: t(`${data.unit}s`, { count: data.amount }) }) };
      case 'approve':
        return { label, text: t(data.accept ? 'accepts' : 'refuses') };
      case 'pick':
        return { label, text: t('pickAs', { what: t(`pick.${data.what}`), name: data.name }) };
      case 'tag':
        return { label, text: data.tag.trim() ? t(`tagText.${data.op}`, { tag: data.tag }) : '' };
      case 'forward':
        return { label, text: data.to.id ? t('forwardTo', { name: data.to.name || data.to.id }) : '' };
      case 'recall':
        return { label, text: t('recallText') };
      case 'moderate':
        return { label, text: data.remove ? t('moderateText.remove') : t('moderateText.mute', { time: muteTime(data.minutes) }) };
    }
  };
}
