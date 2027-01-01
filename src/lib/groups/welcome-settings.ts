import { z } from 'zod';

/** 每一项都不写默认值，原因见 cleanup-settings.ts */
export const WelcomeFields = z.object({
  enabled: z.boolean(),
});
export type WelcomeSettings = z.infer<typeof WelcomeFields>;
export const WELCOME_DEFAULTS: WelcomeSettings = { enabled: false };

/** 内容写好以前不在页面上显示，也不能打开 */
export const WELCOME_READY: boolean = false;
