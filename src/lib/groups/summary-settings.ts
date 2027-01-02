import { hookKind } from '@/lib/bots/hook-notice';
import { z } from 'zod';

/** 打开总结的群，聊天记录最多留这么多天 */
export const SUMMARY_MAX_DAYS = 30;
/** 一个机器人最多总结这么多个群（Discord 是频道）。谁都能把机器人拉进自己的群，不能让别人用光主人的 AI 额度 */
export const SUMMARY_MAX_PLACES = 30;

/** 每一项都不写默认值，原因见 cleanup-settings.ts */
export const SummaryFields = z.object({
  enabled: z.boolean(),
  /** Discord 总结哪几个频道。默认一个都不选，免得把私密频道的内容带出去 */
  channels: z.array(z.string().max(128)).max(50),
  keepDays: z.number().int().min(1).max(SUMMARY_MAX_DAYS),
  /** 每天几点写 */
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  /** 空的用机器人设置里的时区 */
  timezone: z.string().max(64),
  /** owner：发到“有事通知哪里”；group：发回这个群，Discord 是发回各自的频道 */
  to: z.enum(['owner', 'group']),
  /** “有事通知哪里”还有别人看得到时，主人确认过的是哪里。值来自 seenByOthers，换了地方要重新确认 */
  seenOk: z.string().max(800),
});
export type SummarySettings = z.infer<typeof SummaryFields>;
export const SUMMARY_DEFAULTS: SummarySettings = { enabled: false, channels: [], keepDays: SUMMARY_MAX_DAYS, time: '21:00', timezone: '', to: 'owner', seenOk: '' };

type Notify = { notifyTo: { type: 'private' | 'group'; id: string } | null; notifyUrl: string };
/** 通知的地方除了主人还有谁看得到；只有主人自己时是空的 */
export const seenByOthers = ({ notifyTo, notifyUrl }: Notify) => [notifyTo?.type === 'group' ? `group:${notifyTo.id}` : '', hookKind(notifyUrl) === 'wechat' ? '' : notifyUrl].filter(Boolean).join('|');

/** 发在群里的说明：记录什么、保存多久、怎么退出。打开以前页面上先给主人看 */
export function noticeText({ time, keepDays, to }: SummarySettings, zh: boolean, again = false): string {
  return zh
    ? `📝 ${again ? '群聊总结的设置改了' : '这里打开了群聊总结'}。每天 ${time}，AI 会把大家聊的内容写成一小段，${to === 'group' ? '发在这里' : '发给管理机器人的人'}，不写是谁说的。聊天记录最多保存 ${keepDays} 天，总结 7 天后删除。不想被总结，就在这里说「不总结我」。`
    : `📝 ${again ? 'The chat summary settings have changed' : 'Chat summaries are on here'}. Every day at ${time}, AI turns the conversation into a short summary and ${to === 'group' ? 'posts it here' : 'sends it to whoever manages this bot'}, without naming anyone. Messages are kept for up to ${keepDays} days and summaries for 7. To be left out, say “don’t summarize me” here.`;
}

/** 上一次总结怎么样了 */
export const SUMMARY_OUTCOMES = ['sent', 'quiet', 'unsent', 'failed', 'quota', 'noAi', 'ask'] as const;
export type SummaryOutcome = (typeof SUMMARY_OUTCOMES)[number];

/** 卡片要的状态 */
export type SummaryReport = {
  /** 有没有能用的 AI */
  ai: boolean;
  /** id 是群，Discord 是频道。since 为 null：说明还没发出去，没有开始。tried：发过，没发出去 */
  places: { id: string; communityId: string; since: number | null; tried: boolean; outcome?: SummaryOutcome; at?: number }[];
  /** 最近 7 天写好的，新的在前 */
  recent: { id: string; communityId: string; at: number; text: string }[];
};

/** 内容写好以前不在页面上显示，也不能打开 */
export const SUMMARY_READY: boolean = true;
