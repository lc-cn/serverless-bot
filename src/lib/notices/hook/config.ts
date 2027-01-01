import { z } from 'zod';
import type { NoticeItem } from '../settings';

/** GitHub、表单和其他软件发来的消息。页面和服务器都用，不要引用服务器的东西 */

/** 做好以后改成 true，页面上才出现 */
export const HOOK_READY: boolean = false;

export const HookConfigSchema = z.object({});
export type HookConfig = z.infer<typeof HookConfigSchema>;
export const HOOK_DEFAULTS: HookConfig = {};

/** 还没收到过真的时，预览和试发用的例子 */
export const hookSample = (_config: HookConfig, zh: boolean): NoticeItem[] => [{ title: zh ? '这里会写收到的内容' : 'What we receive will appear here' }];
