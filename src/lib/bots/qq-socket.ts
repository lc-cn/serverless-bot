import { QQEd25519 } from '@/lib/crypto/qq-ed25519';
import { getKvRedis } from '@/lib/data-layer';
import { platformFetch } from '@/lib/http/platform-fetch';
import { getBotsByPlatform } from '@/lib/persistence/data';
import { errorForLog } from '@/lib/shared/log-privacy';
import type { BotConfig } from '@/types';
import { forgetWebhookSeen, markWebhookSeen } from './webhook-seen';

/**
 * 和 QQ 保持一条长连接来收消息，主人不用去 QQ 后台填地址。
 * 收到的事件签好名交给本机的接收地址，后面的去重、流程和平台推送过来的完全一样。
 * 只在一直运行的服务器上可用（start-server.mjs 会设 LONG_RUNNING）；Cloudflare 上仍要填地址。
 * https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/event-emit/websocket.html
 */

export const canHoldSockets = () => process.env.LONG_RUNNING === '1';
/** 新接入的机器人才用长连接；以前填过地址的照旧 */
export const usesSocket = (bot: BotConfig) => bot.platform === 'qq' && bot.config.receive === 'socket';

const API = 'https://api.bot.qq.com';
const CHECK_MS = 60_000;
const MAX_WAIT_MS = 5 * 60_000;
const SESSION_SEC = 60 * 60;
/** 连上后这么久没有登录成功，就重新连 */
const LOGIN_MS = 30_000;
/** 稳定这么久才算接好，免得刚连上就断的反复重连 */
const STEADY_MS = 60_000;
/** 会话没变化时隔多久续一次有效期 */
const RENEW_MS = 10 * 60_000;

const GROUP_AND_C2C = 1 << 25;
const INTERACTION = 1 << 26;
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

type Session = { id: string; seq: number };
type Payload = { op: number; s?: number; t?: string; id?: string; d?: any };

export const qqSessionKey = (botId: string) => `bots:qq-socket:${botId}`;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms).unref?.());

class QQSocket {
  private ws: WebSocket | null = null;
  private stopped = false;
  private session: Session | null = null;
  private saved = '';
  private savedAt = 0;
  private level = 0;
  private failures = 0;
  private beat: ReturnType<typeof setInterval> | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;
  /** 登录前是登录期限，登录后用来确认稳定 */
  private watch: ReturnType<typeof setTimeout> | undefined;
  connected = false;

  constructor(
    readonly botId: string,
    readonly appId: string,
    readonly appSecret: string,
  ) {}

  async start(): Promise<void> {
    this.session = await getKvRedis().get<Session>(qqSessionKey(this.botId)).catch(() => null);
    await this.open();
  }

  stop(): void {
    this.stopped = true;
    this.connected = false;
    clearInterval(this.beat);
    clearTimeout(this.watch);
    clearTimeout(this.retry);
    void this.saveSession();
    this.ws?.close(1000);
  }

  private async open(): Promise<void> {
    if (this.stopped) return;
    try {
      const { access_token } = await this.post<{ access_token?: string }>('https://bots.qq.com/app/getAppAccessToken', { appId: this.appId, clientSecret: this.appSecret });
      if (!access_token) throw new Error('AppID 或 AppSecret 不对');
      const token = `QQBot ${access_token}`;
      const gateway = await platformFetch(`${API}/gateway`, { headers: { Authorization: token } });
      const { url } = (await gateway.json()) as { url?: string };
      if (!url?.startsWith('wss://')) throw new Error(`QQ 没有给出连接地址：${gateway.status}`);
      if (!this.stopped) this.listen(new WebSocket(url), token);
    } catch (error) {
      console.warn('[QQ] socket open failed', { botId: this.botId, error: errorForLog(error) });
      this.failed();
    }
  }

  private async post<T>(url: string, body: unknown): Promise<T> {
    const res = await platformFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return (await res.json()) as T;
  }

  private listen(ws: WebSocket, token: string): void {
    this.ws = ws;
    /** 发出心跳后还没等到回应 */
    let silent = false;
    /** 对方没有回应时等不到 close 事件，所以不等它，直接当作断开 */
    const lost = () => {
      if (this.ws !== ws) return;
      this.drop();
      ws.close(4000);
      this.failed();
    };
    clearTimeout(this.watch);
    this.watch = setTimeout(lost, LOGIN_MS);
    const send = (op: number, d: unknown) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ op, d }));

    ws.onmessage = ({ data }) => {
      if (this.ws !== ws) return;
      let payload: Payload;
      try {
        payload = JSON.parse(String(data));
      } catch {
        return;
      }
      silent = false;
      if (payload.op === 10) {
        if (this.session) send(6, { token, session_id: this.session.id, seq: this.session.seq });
        else send(2, { token, intents: INTENTS[this.level], shard: [0, 1], properties: {} });
        clearInterval(this.beat);
        this.beat = setInterval(() => {
          if (silent) return lost();
          silent = true;
          send(1, this.session?.seq ?? null);
          void this.saveSession();
        }, payload.d?.heartbeat_interval ?? 41_250);
      } else if (payload.op === 7) {
        lost();
      } else if (payload.op === 9) {
        this.session = null;
        lost();
      } else if (payload.op === 0) {
        this.dispatch(payload);
      }
    };
    ws.onerror = () => {};
    ws.onclose = ({ code }) => {
      if (this.ws !== ws) return;
      this.drop();
      if (this.stopped) return;
      if (code === NOT_ALLOWED && this.level < INTENTS.length - 1) {
        this.level += 1;
        this.session = null;
        return void this.open();
      }
      if (SESSION_LOST(code) || code === NOT_ALLOWED) this.session = null;
      if (BANNED.includes(code)) {
        this.failures = 20;
        void forgetWebhookSeen(this.botId);
      }
      console.info('[QQ] socket closed', { botId: this.botId, code });
      this.failed();
    };
  }

  private drop(): void {
    this.ws = null;
    this.connected = false;
    clearInterval(this.beat);
    clearTimeout(this.watch);
  }

  private failed(): void {
    if (this.stopped) return;
    this.failures += 1;
    // 连着几次都接不上，在机器人页面重新显示要填的地址
    if (this.failures === 5) void forgetWebhookSeen(this.botId);
    clearTimeout(this.retry);
    this.retry = setTimeout(() => void this.open(), Math.min(1000 * 2 ** this.failures, MAX_WAIT_MS));
    this.retry.unref?.();
  }

  private dispatch(payload: Payload): void {
    if (payload.t === 'READY' || payload.t === 'RESUMED') {
      if (payload.t === 'READY') this.session = { id: String(payload.d?.session_id ?? ''), seq: payload.s ?? 0 };
      this.connected = true;
      clearTimeout(this.watch);
      this.watch = setTimeout(() => (this.failures = 0), STEADY_MS);
      void markWebhookSeen(this.botId);
      void this.saveSession();
      return;
    }
    if (this.session && payload.s) this.session.seq = payload.s;
    void this.deliver(payload);
  }

  /** 和 QQ 推送过来的请求一样签名，交给本机的接收地址 */
  private async deliver(payload: Payload): Promise<void> {
    const body = JSON.stringify(payload);
    // 数据库短时间不可用时多等一会儿，前后约五分钟
    for (let tries = 0; tries < 8; tries++) {
      if (tries) await wait(10_000 * tries);
      try {
        const timestamp = String(Math.floor(Date.now() / 1000));
        const res = await fetch(`http://127.0.0.1:${process.env.PORT || 3000}/api/webhook/qq/${encodeURIComponent(this.botId)}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'QQBot-Callback',
            'X-Signature-Timestamp': timestamp,
            'X-Signature-Ed25519': QQEd25519.sign(this.appSecret, timestamp, body),
          },
          body,
          signal: AbortSignal.timeout(20_000),
        });
        await res.arrayBuffer();
        if (res.ok) return;
        console.warn('[QQ] deliver refused', { botId: this.botId, status: res.status });
        if (res.status < 500) return;
      } catch (error) {
        console.warn('[QQ] deliver failed', { botId: this.botId, error: errorForLog(error) });
      }
    }
  }

  private async saveSession(): Promise<void> {
    const { session } = this;
    if (!session) return;
    const now = `${session.id}:${session.seq}`;
    if (now === this.saved && Date.now() - this.savedAt < RENEW_MS) return;
    this.saved = now;
    this.savedAt = Date.now();
    // 重启后接着收断开期间的消息
    await getKvRedis().set(qqSessionKey(this.botId), session, { ex: SESSION_SEC }).catch(() => {});
  }
}

type Sockets = { all: Map<string, QQSocket>; timer?: ReturnType<typeof setInterval>; syncing?: Promise<void> };
/** 启动代码和接口是分开打包的，要放在全局才是同一份 */
const sockets: Sockets = ((globalThis as { __qqSockets?: Sockets }).__qqSockets ??= { all: new Map() });

async function sync(): Promise<void> {
  const wanted = new Map(
    (await getBotsByPlatform('qq'))
      .filter((bot) => bot.enabled && usesSocket(bot) && bot.config.appId && bot.config.appSecret)
      .map((bot) => [bot.id, bot]),
  );
  for (const [id, socket] of sockets.all) {
    const bot = wanted.get(id);
    if (bot && bot.config.appId === socket.appId && bot.config.appSecret === socket.appSecret) continue;
    socket.stop();
    sockets.all.delete(id);
  }
  for (const [id, bot] of wanted) {
    if (sockets.all.has(id)) continue;
    const socket = new QQSocket(id, String(bot.config.appId), String(bot.config.appSecret));
    sockets.all.set(id, socket);
    void socket.start();
  }
}

/** 按数据库里的机器人开关连接。增加、修改、停用、删除机器人以后调用，平时每分钟核对一次 */
export async function syncQQSockets(): Promise<void> {
  if (!canHoldSockets()) return;
  sockets.timer ??= setInterval(() => void syncQQSockets(), CHECK_MS);
  // 正在核对时可能没看到刚才的修改，等它结束再核对一次
  const run = (sockets.syncing ?? Promise.resolve()).then(sync).catch((error) => console.warn('[QQ] sync sockets failed', errorForLog(error)));
  sockets.syncing = run;
  await run;
}

/** 等它接通，最多等几秒；接不上返回 false */
export async function waitForSocket(botId: string, ms = 6_000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 200))) {
    if (sockets.all.get(botId)?.connected) return true;
  }
  return false;
}
