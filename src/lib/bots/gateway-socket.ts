import { getKvRedis } from '@/lib/data-layer';
import { getBotsByPlatform } from '@/lib/persistence/data';
import { errorForLog } from '@/lib/shared/log-privacy';
import type { BotConfig } from '@/types';
import { isBotOn } from '@/lib/bots/is-bot-on';

/**
 * 和平台保持一条长连接来收消息。QQ 和 Discord 用的是同一套规则：先问好再登录，定时发心跳，断开后从断的地方接着收。
 * 收到的事件交给本机的接收地址，后面的去重、流程和平台推送过来的完全一样。
 * 只在一直运行的服务器上可用（start-server.mjs 会设 LONG_RUNNING）。
 */

export const canHoldSockets = () => process.env.LONG_RUNNING === '1';

const CHECK_MS = 60_000;
const MAX_WAIT_MS = 5 * 60_000;
const SESSION_SEC = 60 * 60;
/** 连上后这么久没有登录成功，就重新连 */
const LOGIN_MS = 30_000;
/** 稳定这么久才算接好，免得刚连上就断的反复重连 */
const STEADY_MS = 60_000;
/** 会话没变化时隔多久续一次有效期 */
const RENEW_MS = 10 * 60_000;

/** url：接着收时要连的地址，平台给了才有。me：Discord 登录时给的编号；intents：登录时要到的权限。接着收时都不会再给 */
export type Session = { id: string; seq: number; url?: string; me?: string; intents?: number };
export type Payload = { op: number; s?: number | null; t?: string | null; id?: string; d?: any };
/** retry 过一会儿再连；now 马上换个方式再连；stop 不再连，要等主人处理 */
export type AfterClose = 'retry' | 'now' | 'stop';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms).unref?.());

/** 交给本机的接收地址，签名由平台那边的规则决定。onWait：这次没成，要等一会儿再试 */
export async function deliverHere({ label, platform, botId }: { label: string; platform: string; botId: string }, body: string, headers: (timestamp: string) => Record<string, string>, onWait?: () => void): Promise<void> {
  // 数据库短时间不可用时多等一会儿。前后约六分钟，比处理到一半就重启时留下的占用（webhook-flow-queue.ts）久
  for (let tries = 0; tries < 9; tries++) {
    if (tries) {
      onWait?.();
      await wait(10_000 * tries);
    }
    try {
      const timestamp = String(Math.floor(Date.now() / 1000));
      const res = await fetch(`http://127.0.0.1:${process.env.PORT || 3000}/api/webhook/${platform}/${encodeURIComponent(botId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers(timestamp) },
        body,
        signal: AbortSignal.timeout(20_000),
      });
      await res.arrayBuffer();
      if (res.ok) return;
      console.warn(`[${label}] deliver refused`, { botId, status: res.status });
      if (res.status < 500) return;
    } catch (error) {
      console.warn(`[${label}] deliver failed`, { botId, error: errorForLog(error) });
    }
  }
}

/** 一直开着、等平台送消息来的东西 */
export interface Held {
  start(): Promise<void>;
  stop(): void;
  readonly connected: boolean;
  readonly refused: boolean;
}

export abstract class GatewaySocket implements Held {
  /** 日志里的平台名 */
  protected abstract readonly label: string;
  protected abstract readonly sessionKey: string;
  protected session: Session | null = null;
  protected failures = 0;
  protected ws: WebSocket | null = null;
  protected stopped = false;
  private saved = '';
  private savedAt = 0;
  private beat: ReturnType<typeof setTimeout> | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;
  /** 登录前是登录期限，登录后用来确认稳定 */
  private watch: ReturnType<typeof setTimeout> | undefined;
  connected = false;
  /** 平台不让连，重试没有用 */
  refused = false;

  constructor(readonly botId: string) {}

  /** 问平台该连哪里、拿什么登录；失败时抛错 */
  protected abstract dial(): Promise<{ url: string; token: string }>;
  protected abstract identity(token: string): object;
  /** 连接断开后怎么办；会话不能再用时要清掉 session */
  protected abstract afterClose(code: number): AfterClose;
  /** 登录或接着收成功 */
  protected onReady(_payload: Payload): void {}
  protected onFailed(): void {}
  protected abstract receive(payload: Payload): void;
  /** 平台说会话无效时，还能不能接着用 */
  protected canKeep(_payload: Payload): boolean {
    return false;
  }
  /** 重启后从哪里接着收。收到了但还没处理完的，重启后要再收一遍 */
  protected handledUpTo(session: Session): number {
    return session.seq;
  }
  protected firstBeat(interval: number): number {
    return interval;
  }

  async start(): Promise<void> {
    this.session = await getKvRedis().get<Session>(this.sessionKey).catch(() => null);
    await this.open();
  }

  stop(): void {
    this.stopped = true;
    this.connected = false;
    clearTimeout(this.beat);
    clearTimeout(this.watch);
    clearTimeout(this.retry);
    void this.saveSession();
    this.ws?.close(1000);
  }

  /** 不要原来的会话，重新登录 */
  protected relogin(): void {
    const { ws } = this;
    this.drop();
    this.session = null;
    ws?.close(1000);
    void this.open();
  }

  protected async open(): Promise<void> {
    if (this.stopped) return;
    try {
      const { url, token } = await this.dial();
      if (!url.startsWith('wss://')) throw new Error('平台没有给出连接地址');
      if (!this.stopped) this.listen(new WebSocket(url), token);
    } catch (error) {
      console.warn(`[${this.label}] socket open failed`, { botId: this.botId, error: errorForLog(error) });
      if (!this.refused) this.failed();
    }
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
        else send(2, this.identity(token));
        const interval: number = payload.d?.heartbeat_interval ?? 41_250;
        const next = () => {
          if (silent) return lost();
          silent = true;
          send(1, this.session?.seq ?? null);
          void this.saveSession();
          this.beat = setTimeout(next, interval);
        };
        clearTimeout(this.beat);
        this.beat = setTimeout(next, this.firstBeat(interval));
      } else if (payload.op === 1) {
        send(1, this.session?.seq ?? null);
      } else if (payload.op === 7) {
        lost();
      } else if (payload.op === 9) {
        if (!this.canKeep(payload)) this.session = null;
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
      const next = this.afterClose(code);
      if (next === 'now') return void this.open();
      console.info(`[${this.label}] socket closed`, { botId: this.botId, code });
      if (next === 'stop') this.refused = true;
      else this.failed();
    };
  }

  private drop(): void {
    this.ws = null;
    this.connected = false;
    clearTimeout(this.beat);
    clearTimeout(this.watch);
  }

  private failed(): void {
    if (this.stopped) return;
    this.failures += 1;
    this.onFailed();
    this.reopenIn(Math.min(1000 * 2 ** this.failures, MAX_WAIT_MS));
  }

  private reopenIn(ms: number): void {
    clearTimeout(this.retry);
    this.retry = setTimeout(() => void this.open(), ms);
    this.retry.unref?.();
  }

  private dispatch(payload: Payload): void {
    if (payload.t === 'READY' || payload.t === 'RESUMED') {
      if (payload.t === 'READY') this.session = { id: String(payload.d?.session_id ?? ''), seq: payload.s ?? 0, url: payload.d?.resume_gateway_url };
      this.connected = true;
      clearTimeout(this.watch);
      this.watch = setTimeout(() => (this.failures = 0), STEADY_MS);
      this.onReady(payload);
      void this.saveSession();
      return;
    }
    if (this.session && payload.s) this.session.seq = payload.s;
    this.receive(payload);
  }

  protected deliver(platform: string, body: string, headers: (timestamp: string) => Record<string, string>, onWait?: () => void): Promise<void> {
    return deliverHere({ label: this.label, platform, botId: this.botId }, body, headers, onWait);
  }

  private async saveSession(): Promise<void> {
    const { session } = this;
    if (!session) return;
    const seq = this.handledUpTo(session);
    const now = `${session.id}:${seq}`;
    if (now === this.saved && Date.now() - this.savedAt < RENEW_MS) return;
    this.saved = now;
    this.savedAt = Date.now();
    // 重启后接着收断开期间的消息
    await getKvRedis().set(this.sessionKey, { ...session, seq }, { ex: SESSION_SEC }).catch(() => {});
  }
}

type HeldAll<S> = { all: Map<string, { key: string; socket: S }>; timer?: ReturnType<typeof setInterval>; syncing?: Promise<void> };
/** 启动代码和接口是分开打包的，要放在全局才是同一份 */
const everything = ((globalThis as { __gatewaySockets?: Record<string, HeldAll<Held>> }).__gatewaySockets ??= {});

/**
 * 一个平台上所有机器人的长连接。
 * wants：这个机器人要不要连。要连时返回密钥这类内容，变了就重新连；不连返回 null
 */
export function holdSockets<S extends Held>(platform: string, wants: (bot: BotConfig) => string | null, make: (bot: BotConfig) => S) {
  const held = (everything[platform] ??= { all: new Map() }) as unknown as HeldAll<S>;

  async function check(): Promise<void> {
    const wanted = new Map<string, { bot: BotConfig; key: string }>();
    for (const bot of await getBotsByPlatform(platform)) {
      const key = isBotOn(bot) ? wants(bot) : null;
      if (key) wanted.set(bot.id, { bot, key });
    }
    for (const [id, { key, socket }] of held.all) {
      if (wanted.get(id)?.key === key) continue;
      socket.stop();
      held.all.delete(id);
    }
    for (const [id, { bot, key }] of wanted) {
      if (held.all.has(id)) continue;
      const socket = make(bot);
      held.all.set(id, { key, socket });
      void socket.start();
    }
  }

  /** 按数据库里的机器人开关连接。增加、修改、停用、删除机器人以后调用，平时每分钟核对一次 */
  async function sync(): Promise<void> {
    if (!canHoldSockets()) return;
    held.timer ??= setInterval(() => void sync(), CHECK_MS);
    // 正在核对时可能没看到刚才的修改，等它结束再核对一次
    const run = (held.syncing ?? Promise.resolve()).then(check).catch((error) => console.warn(`[${platform}] sync sockets failed`, errorForLog(error)));
    held.syncing = run;
    await run;
  }

  /** 等它接通，最多等几秒；接不上返回 false */
  async function waitFor(botId: string, ms = 6_000): Promise<boolean> {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 200))) {
      const socket = held.all.get(botId)?.socket;
      if (socket?.connected) return true;
      if (socket?.refused) return false;
    }
    return false;
  }

  /** 符合条件的断开，下次核对时重新连 */
  function forget(botId: string, when: (socket: S) => boolean): void {
    const socket = held.all.get(botId)?.socket;
    if (!socket || !when(socket)) return;
    socket.stop();
    held.all.delete(botId);
  }

  return { sync, waitFor, forget, get: (botId: string): S | undefined => held.all.get(botId)?.socket };
}
