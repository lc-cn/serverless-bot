import { z } from 'zod';

/** 每一项都不写默认值：个别群只存改过的项，默认值会把共用的设置盖掉。默认值写在下面 */
export const CleanupFields = z.object({
  enabled: z.boolean(),
  /** 查广告链接 */
  links: z.boolean(),
  /** 放行的域名 */
  sites: z.array(z.string().max(253)).max(200),
  /** 违禁词 */
  words: z.array(z.string().trim().min(1).max(50)).max(500),
  /** 查刷屏 */
  flood: z.boolean(),
  /** 进群 24 小时内不能发链接和图片 */
  newcomers: z.boolean(),
});
export type CleanupSettings = z.infer<typeof CleanupFields>;
export const CLEANUP_DEFAULTS: CleanupSettings = { enabled: false, links: true, sites: [], words: [], flood: true, newcomers: false };

/** 内容写好以前不在页面上显示，也不能打开 */
export const CLEANUP_READY: boolean = false;
