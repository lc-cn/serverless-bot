import { QQEd25519 } from '@/lib/crypto/qq-ed25519';
import { platformFetch } from '@/lib/http/platform-fetch';
import type { BotConfig } from '@/types';
import { QQAdapter } from '@/adapters/qq';
import { INTERACTION, qqSessionKey } from '@/adapters/qq/session';
import { QuickCheck } from '@/lib/groups/quick-check';
import { SocketQueue } from './socket-queue';
import { canHoldSockets, GatewaySocket, holdSockets, type AfterClose, type Payload, type Session } from './gateway-socket';
import { forgetWebhookSeen, markWebhookSeen } from './webhook-seen';

/**
 * 和 QQ 保持一条长连接来收消息，主人不用去 QQ 后台填地址。Cloudflare 上仍要填地址。
 * https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/event-emit/websocket.html
 */

export { canHoldSockets };
/** 新接入的机器人才用长连接；以前填过地址的照旧 */
export const usesSocket = (bot: BotConfig) => bot.platform === 'qq' && bot.config.receive === 'socket';

const API = 'https://api.bot.qq.com';

const GROUP_AND_C2C = 1 << 25;
const GROUP_MEMBER = 1 << 24;
const DIRECT_MESSAGE = 1 << 12;
const CHANNEL_MESSAGE = 1 << 30;
/** 没有权限的事件会让整条连接被拒绝，所以从多到少试 */
const INTENTS = [
  GROUP_AND_C2C | INTERACTION | GROUP_MEMBER | DIRECT_MESSAGE | CHANNEL_MESSAGE,
  GROUP_AND_C2C | INTERACTION | GROUP_MEMBER,
  GROUP_AND_C2C | INTERACTION,
  GROUP_AND_C2C,
];
const NOT_ALLOWED = 4014;
/** 会话不能再接着用，要重新登录 */
const SESSION_LOST = (code: number) => [4006, 4007, 4009].includes(code) || (code >= 4900 && code <= 4913);
/** 机器人下架或被封 */
const BANNED = [4914, 4915];

/** 群里的消息同时处理几条；多的排队，太多时先丢没有 @ 机器人的闲聊。私聊不排队：连着说的几句要一起到，才合得起来 */
const AT_ONCE = 16;
const MAX_QUEUE = 300;
const MAX_ASIDE = 20;
const groupOf = ({ d }: Payload) => String(d?.group_openid ?? '');

export { qqSessionKey };

class QQSocket extends GatewaySocket {
  protected readonly label = 'QQ';
  protected readonly sessionKey: string;
  private level = 0;
  private readonly quick = new QuickCheck(this.botId);
  private readonly parser = new QQAdapter();
  /** 同一个群里的一条条来 */
  private readonly queue = new SocketQueue({
    atOnce: AT_ONCE,
    max: MAX_QUEUE,
    maxAside: MAX_ASIDE,
    placeOf: groupOf,
    canDrop: ({ t }) => t === 'GROUP_MESSAGE_CREATE' || t === 'GROUP_AT_MESSAGE_CREATE',
    isChat: (x) => this.isChat(x),
    run: (x, stepAside) => this.send(x, stepAside),
    onDrop: () => console.warn('[QQ] too many messages, dropped one', { botId: this.botId }),
  });

  constructor(
    botId: string,
    private readonly appId: string,
    private readonly appSecret: string,
  ) {
    super(botId);
    this.sessionKey = qqSessionKey(botId);
  }

  protected async dial() {
    const res = await platformFetch('https://bots.qq.com/app/getAppAccessToken', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: this.appId, clientSecret: this.appSecret }),
    });
    const { access_token } = (await res.json()) as { access_token?: string };
    if (!access_token) throw new Error('AppID 或 AppSecret 不对');
    const token = `QQBot ${access_token}`;
    const gateway = await platformFetch(`${API}/gateway`, { headers: { Authorization: token } });
    const { url } = (await gateway.json()) as { url?: string };
    return { url: url ?? '', token };
  }

  protected identity(token: string) {
    return { token, intents: INTENTS[this.level], shard: [0, 1], properties: {} };
  }

  protected afterClose(code: number): AfterClose {
    if (code === NOT_ALLOWED && this.level < INTENTS.length - 1) {
      this.level += 1;
      this.session = null;
      return 'now';
    }
    if (SESSION_LOST(code) || code === NOT_ALLOWED) this.session = null;
    if (BANNED.includes(code)) {
      this.failures = 20;
      void forgetWebhookSeen(this.botId);
    }
    return 'retry';
  }

  protected onReady({ t }: Payload): void {
    // 发按钮时要看能不能收到点击；接着收时沿用登录那次的
    if (t === 'READY' && this.session) this.session.intents = INTENTS[this.level];
    void markWebhookSeen(this.botId);
  }

  protected onFailed(): void {
    // 连着几次都接不上，在机器人页面重新显示要填的地址
    if (this.failures === 5) void forgetWebhookSeen(this.botId);
  }

  protected handledUpTo(session: Session) {
    return this.queue.handledUpTo(session);
  }

  stop(): void {
    super.stop();
    this.queue.clear();
  }

  protected receive(payload: Payload): void {
    const group = groupOf(payload);
    // 点了按钮要马上有反应，不排在别人的消息后面
    if (!group || payload.t === 'INTERACTION_CREATE') return void this.send(payload);
    this.quick.prepare(group);
    this.queue.add(payload, this.session?.id);
  }

  private isChat(x: Payload): boolean {
    if (x.t !== 'GROUP_MESSAGE_CREATE' || x.d.mentions?.some((m: { is_you?: boolean }) => m.is_you)) return false;
    return !this.quick.hits(this.parser.parseMessage(this.botId, x));
  }

  /** 和 QQ 推送过来的请求一样签名 */
  private send(payload: Payload, stepAside?: () => void): Promise<void> {
    const body = JSON.stringify(payload);
    return this.deliver('qq', body, (timestamp) => ({
      'User-Agent': 'QQBot-Callback',
      'X-Signature-Timestamp': timestamp,
      'X-Signature-Ed25519': QQEd25519.sign(this.appSecret, timestamp, body),
    }), stepAside);
  }
}

const sockets = holdSockets(
  'qq',
  (bot) => (usesSocket(bot) && bot.config.appId && bot.config.appSecret ? JSON.stringify([bot.config.appId, bot.config.appSecret]) : null),
  (bot) => new QQSocket(bot.id, String(bot.config.appId), String(bot.config.appSecret)),
);

export const syncQQSockets = sockets.sync;
/** 等它接通，最多等几秒；接不上返回 false */
export const waitForSocket = sockets.waitFor;
