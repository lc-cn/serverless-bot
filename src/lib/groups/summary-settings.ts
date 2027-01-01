import { z } from 'zod';

/** 打开总结的群，聊天记录最多留这么多天 */
export const SUMMARY_MAX_DAYS = 30;

/** 每一项都不写默认值，原因见 cleanup-settings.ts */
export const SummaryFields = z.object({
  enabled: z.boolean(),
  /** Discord 总结哪几个频道。默认一个都不选，免得把私密频道的内容带出去 */
  channels: z.array(z.string().max(128)).max(50),
  keepDays: z.number().int().min(1).max(SUMMARY_MAX_DAYS),
});
export type SummarySettings = z.infer<typeof SummaryFields>;
export const SUMMARY_DEFAULTS: SummarySettings = { enabled: false, channels: [], keepDays: SUMMARY_MAX_DAYS };

/** 内容写好以前不在页面上显示，也不能打开 */
export const SUMMARY_READY: boolean = false;
