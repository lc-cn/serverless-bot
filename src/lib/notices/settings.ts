import { z } from 'zod';
import { FEED_DEFAULTS, FEED_READY, FeedConfigSchema, feedSample, type FeedConfig } from './feed/config';
import { HOOK_DEFAULTS, HOOK_READY, HookConfigSchema, hookSample, type HookConfig } from './hook/config';

/** 自动消息的两种来源：feed 网站有新内容，hook 是 GitHub、表单或其他软件发来的。页面和服务器都用 */

export const NOTICE_KINDS = ['feed', 'hook'] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];
export type NoticeConfigs = { feed: FeedConfig; hook: HookConfig };
export type NoticeConfig = FeedConfig | HookConfig;

export const isNoticeReady = (kind: NoticeKind): boolean => ({ feed: FEED_READY, hook: HOOK_READY })[kind];
export const configSchema = (kind: NoticeKind): z.ZodType<NoticeConfig> => ({ feed: FeedConfigSchema, hook: HookConfigSchema })[kind];
export const configDefaults = (kind: NoticeKind): NoticeConfig => ({ feed: FEED_DEFAULTS, hook: HOOK_DEFAULTS })[kind];
export const sampleOf = (kind: NoticeKind, config: NoticeConfig, zh: boolean): NoticeItem[] => (kind === 'feed' ? feedSample(config as FeedConfig, zh) : hookSample(config as HookConfig, zh));

/** 一件新鲜事。外面来的文字照原样放进来，生成消息时统一清理 */
export type NoticeItem = {
  title: string;
  url?: string;
  /** 表单里的一项项内容。personal：手机号这类，发到群里遮住中间几位。blank：没填的，找有没有设好的字时不算 */
  lines?: { label?: string; value: string; personal?: boolean; blank?: boolean }[];
};

export const MAX_WORDS = 20;
/** 每种来源都有的设置。words：只发含有其中某一个的，空的表示都发 */
export const NoticeBasicsSchema = z.object({
  name: z.string().trim().min(1).max(60),
  words: z.array(z.string().trim().min(1).max(40)).max(MAX_WORDS).default([]),
});

export const isNoticeId = (id: string) => id.startsWith('notice_');
