/** 提醒能发到的地址只认这几家，不会被拿来访问别的网址。浏览器和服务端共用 */
const HOOKS = [
  { kind: 'feishu', host: /^open\.(feishu\.cn|larksuite\.com)$/, path: /^\/open-apis\/bot\/v2\/hook\/[\w-]+$/ },
  { kind: 'wecom', host: /^qyapi\.weixin\.qq\.com$/, path: /^\/cgi-bin\/webhook\/send$/ },
  { kind: 'dingtalk', host: /^oapi\.dingtalk\.com$/, path: /^\/robot\/send$/ },
  // Server酱 Turbo：发到主人自己的微信
  { kind: 'wechat', host: /^sctapi\.ftqq\.com$/, path: /^\/SCT\w+\.send$/ },
] as const;
export type HookKind = (typeof HOOKS)[number]['kind'];
export type GroupHook = Exclude<HookKind, 'wechat'>;

/** 认不出来时返回 null */
export function hookKind(address: string): HookKind | null {
  try {
    const { protocol, hostname, port, pathname, username, password } = new URL(address.trim());
    if (protocol !== 'https:' || port || username || password) return null;
    return HOOKS.find((x) => x.host.test(hostname) && x.path.test(pathname))?.kind ?? null;
  } catch {
    return null;
  }
}

/** 群机器人。自动消息只能发到这些：个人微信一天只有几条，留给客人在等时用 */
export function groupHookKind(address: string): GroupHook | null {
  const kind = hookKind(address);
  return kind === 'wechat' ? null : kind;
}

/** 提醒只发到个人微信：一天只有几条，同一位客人、同一件事要少说几次，留给别的客人 */
export const isScarce = (x: { notifyTo: unknown; notifyUrl: string }): boolean => !x.notifyTo && hookKind(x.notifyUrl) === 'wechat';

/** 主人粘贴的是 SendKey，存成地址，别处就不用分两种 */
export const wechatAddress = (key: string): string => (/^SCT\w+$/.test(key.trim()) ? `https://sctapi.ftqq.com/${key.trim()}.send` : key.trim());
export const wechatKey = (address: string): string => (hookKind(address) === 'wechat' ? new URL(address.trim()).pathname.slice(1, -'.send'.length) : address);

/** 各家要的格式 */
export const hookBody = (kind: GroupHook, said: string) => {
  // 飞书会把 <at user_id="all"> 当成提醒所有人，客人的话里不能带着
  const text = said.replaceAll('<', '＜');
  return kind === 'feishu' ? { msg_type: 'text', content: { text } } : { msgtype: 'text', text: { content: text } };
};

/** 这几家出错时也返回 200，要看内容里的编号 */
export function hookError(kind: GroupHook, reply: unknown): string | null {
  const x = (reply ?? {}) as { code?: number; msg?: string; StatusCode?: number; errcode?: number; errmsg?: string };
  const code = kind === 'feishu' ? (x.code ?? x.StatusCode) : x.errcode;
  return code === 0 ? null : `${code ?? '?'} ${x.msg ?? x.errmsg ?? ''}`.trim();
}
