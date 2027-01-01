import { z } from 'zod';
import type { NoticeItem } from '../settings';

/** 网站有新内容。页面和服务器都用，不要引用服务器的东西 */

/** 做好以后改成 true，页面上才出现 */
export const FEED_READY: boolean = false;

export const FeedConfigSchema = z.object({});
export type FeedConfig = z.infer<typeof FeedConfigSchema>;
export const FEED_DEFAULTS: FeedConfig = {};

/** 还没有新内容时，预览和试发用的例子 */
export const feedSample = (_config: FeedConfig, zh: boolean): NoticeItem[] => [{ title: zh ? '这里会写新内容的标题' : 'The title of a new post will appear here', url: 'https://example.com/news' }];
