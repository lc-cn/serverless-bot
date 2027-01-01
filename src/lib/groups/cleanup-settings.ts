import { z } from 'zod';
import { toSite } from './text';

/** 第几次违规禁言多久，单位秒；0 是只删掉并提醒 */
export const MUTE_CHOICES = [0, 600, 3600, 86_400, 604_800] as const;
const mute = z.number().refine((x) => (MUTE_CHOICES as readonly number[]).includes(x));

/** 每一项都不写默认值：个别群只存改过的项，默认值会把共用的设置盖掉。默认值写在下面 */
export const CleanupFields = z.object({
  enabled: z.boolean(),
  /** 查广告链接 */
  links: z.boolean(),
  /** 放行的域名，只存 example.com 这样的写法 */
  sites: z.array(z.string().max(253).refine((x) => toSite(x) === x)).max(200),
  /** 违禁词 */
  words: z.array(z.string().trim().min(1).max(50)).max(500),
  /** 查刷屏 */
  flood: z.boolean(),
  /** 进群 24 小时内不能发链接和图片 */
  newcomers: z.boolean(),
  /** 第 1 次、第 2 次、第 3 次起禁言多久 */
  mute1: mute,
  mute2: mute,
  mute3: mute,
});
export type CleanupSettings = z.infer<typeof CleanupFields>;
export const CLEANUP_DEFAULTS: CleanupSettings = { enabled: false, links: true, sites: [], words: [], flood: true, newcomers: false, mute1: 0, mute2: 600, mute3: 86_400 };

/** 内容写好以前不在页面上显示，也不能打开 */
export const CLEANUP_READY: boolean = true;

/** 违反了哪一条 */
export const CLEANUP_RULES = ['link', 'word', 'flood', 'newcomer'] as const;
export type CleanupRule = (typeof CLEANUP_RULES)[number];
