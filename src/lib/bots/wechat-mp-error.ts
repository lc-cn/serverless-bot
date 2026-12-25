export type WechatMpErrorKind = 'wechatIp' | 'wechatPermission' | 'wechatSecret' | 'wechatWindow' | 'wechatQuota' | 'wechatLeft';

const KINDS: Record<number, WechatMpErrorKind> = {
  40164: 'wechatIp',
  48001: 'wechatPermission',
  40001: 'wechatSecret',
  40013: 'wechatSecret',
  40125: 'wechatSecret',
  45015: 'wechatWindow',
  45047: 'wechatWindow',
  45009: 'wechatQuota',
  43004: 'wechatLeft',
};

const TEXT: Record<WechatMpErrorKind, string> = {
  wechatIp: '服务器 IP 不在公众号的 IP 白名单里',
  wechatPermission: '这个公众号没有客服消息权限，不能主动发消息，只能在对方发来消息时回复',
  wechatSecret: 'AppID 或 AppSecret 不正确',
  wechatWindow: '对方 48 小时内没有发过消息，或者连续发给对方的条数到了上限',
  wechatLeft: '对方已经取消关注，收不到消息',
  wechatQuota: '今天调用微信接口的次数用完了',
};

/** 微信返回的错误，附上错误码和原文 */
export function wechatMpErrorText(code: number | undefined, message: string | undefined): string {
  const kind = KINDS[code ?? 0];
  return `微信 ${code ?? '?'}：${[kind && TEXT[kind], message].filter(Boolean).join('。')}`;
}

/** 从错误文字看出该怎么处理；ip 是要加进白名单的地址，由微信给出 */
export function wechatMpErrorKind(error: string): { kind: WechatMpErrorKind; ip: string } | null {
  const kind = KINDS[Number(/微信 (\d+)：/.exec(error)?.[1])];
  if (!kind) return null;
  const ip = /invalid ip ([\d.]+)/.exec(error)?.[1] ?? '';
  return kind === 'wechatIp' && !ip ? null : { kind, ip };
}

/** 没有权限、不在白名单、超过 48 小时或条数到了上限：现在发不了，对方再说话时可以随响应带上 */
const NEXT_MESSAGE = [48001, 40164, 45015, 45047];

export const keepsUntilNextMessage = (error: string) => NEXT_MESSAGE.includes(Number(/微信 (\d+)：/.exec(error)?.[1]));
