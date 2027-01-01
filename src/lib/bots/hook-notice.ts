/** 群机器人的地址只认这几家，不会被拿来访问别的网址。浏览器和服务端共用 */
const HOOKS = [
  { kind: 'feishu', host: /^open\.(feishu\.cn|larksuite\.com)$/, path: /^\/open-apis\/bot\/v2\/hook\/[\w-]+$/ },
  { kind: 'wecom', host: /^qyapi\.weixin\.qq\.com$/, path: /^\/cgi-bin\/webhook\/send$/ },
  { kind: 'dingtalk', host: /^oapi\.dingtalk\.com$/, path: /^\/robot\/send$/ },
] as const;
export type HookKind = (typeof HOOKS)[number]['kind'];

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

/** 各家要的格式 */
export const hookBody = (kind: HookKind, said: string) => {
  // 飞书会把 <at user_id="all"> 当成提醒所有人，客人的话里不能带着
  const text = said.replaceAll('<', '＜');
  return kind === 'feishu' ? { msg_type: 'text', content: { text } } : { msgtype: 'text', text: { content: text } };
};

/** 这几家出错时也返回 200，要看内容里的编号 */
export function hookError(kind: HookKind, reply: unknown): string | null {
  const x = (reply ?? {}) as { code?: number; msg?: string; StatusCode?: number; errcode?: number; errmsg?: string };
  const code = kind === 'feishu' ? (x.code ?? x.StatusCode) : x.errcode;
  return code === 0 ? null : `${code ?? '?'} ${x.msg ?? x.errmsg ?? ''}`.trim();
}
