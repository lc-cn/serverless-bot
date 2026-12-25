import { z } from 'zod';

/** 聊天窗口底部的菜单。浏览器和服务端共用，各平台的适配器负责换成自己的格式 */

export type MenuAction =
  /** 点一下等于对方说了这句话 */
  | { do: 'say'; text: string }
  | { do: 'open'; url: string }
  /** 微信小程序；url 给打不开小程序的旧版微信用 */
  | { do: 'mini'; appId: string; path: string; url: string }
  /** 平台上已有、这里不能改的项，原样留着 */
  | { do: 'keep'; raw: Record<string, unknown> };
export type MenuLeaf = { name: string } & MenuAction;
export type MenuItem = MenuLeaf | { name: string; do: 'group'; items: MenuLeaf[] };

export type MenuRules = {
  /** 最多几项，和一个分组里最多几项 */
  top: number;
  sub: number;
  /** 名字最多多长：一个汉字算 2，一个字母或数字算 1 */
  topName: number;
  subName: number;
  /** 说的话最多多少字节 */
  sayBytes: number;
  /** 能选哪些动作 */
  kinds: Exclude<MenuItem['do'], 'keep'>[];
  /** 点一下只能等于说出这一项的名字，不能另写 */
  saysName?: boolean;
  /** 网址要以 https:// 开头 */
  httpsOnly?: boolean;
};

const RULES: Record<string, MenuRules> = {
  // 名字超过时微信会截断，EventKey 最多 128 字节，前面还要加标记
  wechat_mp: { top: 3, sub: 5, topName: 8, subName: 16, sayBytes: 120, kinds: ['say', 'open', 'mini', 'group'] },
  // 点了会发出一条命令，换不了网页
  telegram: { top: 10, sub: 0, topName: 40, subName: 0, sayBytes: 0, kinds: ['say'], saysName: true },
  qq: { top: 10, sub: 5, topName: 10, subName: 14, sayBytes: 300, kinds: ['say', 'open', 'group'], httpsOnly: true },
};

/** 没有菜单的平台返回 null */
export const menuRulesFor = (platform: string): MenuRules | null => RULES[platform] ?? null;

const bytes = (s: string) => new TextEncoder().encode(s).length;
export const nameLength = (name: string) => [...name.trim()].reduce((n, c) => n + (c.charCodeAt(0) < 128 ? 1 : 2), 0);

const text = (max: number) => z.string().trim().max(max);
const leaves = [
  z.object({ name: text(60), do: z.literal('say'), text: text(200) }),
  z.object({ name: text(60), do: z.literal('open'), url: text(1000) }),
  z.object({ name: text(60), do: z.literal('mini'), appId: text(50), path: text(500), url: text(1000) }),
  z.object({ name: text(60), do: z.literal('keep'), raw: z.record(z.string(), z.unknown()) }),
] as const;
export const MenuSchema = z
  .array(z.discriminatedUnion('do', [...leaves, z.object({ name: text(60), do: z.literal('group'), items: z.array(z.discriminatedUnion('do', [...leaves])).max(10) })]))
  .max(10);

export type MenuProblem = 'kind' | 'name' | 'nameLong' | 'say' | 'sayLong' | 'url' | 'mini' | 'empty' | 'tooMany';

const isUrl = (url: string, { httpsOnly }: MenuRules) =>
  (httpsOnly ? /^https:\/\/[^\s<>"]+$/i : /^https?:\/\/[^\s<>"]+$/i).test(url.trim()) && URL.canParse(url.trim()) && bytes(url.trim()) <= 1000;

/** 这一项还缺什么；填好了返回 null */
export function menuProblem(item: MenuItem, rules: MenuRules, inGroup = false): MenuProblem | null {
  if (!item.name.trim()) return 'name';
  // 已有的项名字太长时平台自己会截断，不逼主人改
  if (item.do !== 'keep' && nameLength(item.name) > (inGroup ? rules.subName : rules.topName)) return 'nameLong';
  if (item.do !== 'keep' && !rules.kinds.includes(item.do)) return 'kind';
  switch (item.do) {
    case 'group':
      return item.items.length === 0 ? 'empty' : item.items.length > rules.sub ? 'tooMany' : null;
    case 'say':
      return rules.saysName ? null : !item.text.trim() ? 'say' : bytes(item.text.trim()) > rules.sayBytes ? 'sayLong' : null;
    case 'open':
      return isUrl(item.url, rules) ? null : 'url';
    case 'mini':
      return item.appId.trim() && item.path.trim() && isUrl(item.url, rules) ? null : 'mini';
    case 'keep':
      return null;
  }
}

export const isMenuReady = (items: MenuItem[], rules: MenuRules): boolean =>
  items.length <= rules.top &&
  items.every((item) => !menuProblem(item, rules) && (item.do !== 'group' || item.items.every((x) => !menuProblem(x, rules, true))));

export type ChatMenu = {
  items: MenuItem[];
  /** 平台允许从这里改 */
  canEdit: boolean;
  /** 查不到时，平台给出的原因 */
  error?: string;
};
