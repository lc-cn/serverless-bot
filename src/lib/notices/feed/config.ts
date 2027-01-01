import { z } from 'zod';
import type { NoticeItem } from '../settings';

/** 网站有新内容。页面和服务器都用，不要引用服务器的东西 */

/** 做好以后改成 true，页面上才出现 */
export const FEED_READY: boolean = true;
/** 从没有自带更新列表的网页上认文章列表。拿真实网站试过七成以上认对才打开；关着时只支持自带更新列表的 */
export const LISTS_READY: boolean = false;

/** 一次最多列几条，其余写“还有几条” */
export const MAX_LISTED = 5;

const address = z.string().trim().max(500).regex(/^https?:\/\/\S+$/i);
/** 主人看过并确认的结果，由预览接口给出 */
export const FeedConfigSchema = z.object({
  /** 主人填的网址 */
  url: address,
  /** 真正去读的：网站自带的更新列表，或者主人填的那一页 */
  source: address,
  /** 没有自带更新列表的：页面上哪一组链接。key 是它在网页里的位置，index 是一样位置里的第几组 */
  list: z.object({ key: z.string().regex(/^[0-9a-f]{16}$/), index: z.number().int().min(0).max(200) }).optional(),
  /** 确认时最新的一条，预览和试发用 */
  sample: z.object({ title: z.string().max(200), url: z.string().max(500).optional() }).optional(),
  /** 什么时候确认的。重新确认以后从那时开始算新的 */
  at: z.number().int().min(0),
});
export type FeedConfig = z.infer<typeof FeedConfigSchema>;
/** 还没看过网站，这样存不进去 */
export const FEED_DEFAULTS: FeedConfig = { url: '', source: '', at: 0 };

/** 还没有新内容时，预览和试发用的例子 */
export const feedSample = ({ sample }: FeedConfig, zh: boolean): NoticeItem[] => [sample ?? { title: zh ? '这里会写新内容的标题' : 'The title of a new post will appear here', url: 'https://example.com/news' }];

/** 预览接口的回答 */
export type FeedChoice = { config: FeedConfig; items: NoticeItem[]; count: number };
export type FeedPreview = {
  /** 网站的名字，帮主人起名 */
  name: string;
  /** feed 自带更新列表，不用选；lists 是认出来的几组，要主人确认 */
  feed?: FeedChoice;
  lists?: FeedChoice[];
  /** 贴的像是首页 */
  home?: boolean;
  /** 页面上像“通知公告”的链接 */
  suggest?: { title: string; url: string }[];
  everyMinutes: number;
};
