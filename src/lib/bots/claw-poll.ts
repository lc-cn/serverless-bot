import { CLAW_SIGNATURE, signClaw } from '@/adapters/wechat-claw/adapter';
import { loginOf, personIn } from '@/adapters/wechat-claw/bot';
import { getUpdates, LoginLost, notify, type Credentials, type Updates } from '@/adapters/wechat-claw/ilink';
import { readCursor, saveChatToken, saveCursor } from '@/adapters/wechat-claw/state';
import { tellLoggedOut } from '@/lib/assistant/elsewhere';
import { errorForLog } from '@/lib/shared/log-privacy';
import { deliverHere, holdSockets, type Held } from './gateway-socket';
import { forgetWebhookSeen, markWebhookSeen } from './webhook-seen';

/**
 * 从微信取个人微信里 ClawBot 收到的消息。那边没有推送，只能一直问，没有消息时一次约 35 秒。
 * 取到的交给本机的接收地址，后面和别的平台一样。
 */

const LABEL = 'WechatClaw';
const WAIT_MS = 35_000;
const MAX_WAIT_MS = 2 * 60_000;
/** 登录失效后隔这么久再问，和官方插件一样。多半要重新扫码，扫了马上换成新的 */
const LOST_MS = 60 * 60_000;
/** 很快就回来又没有消息时歇一下，免得那边出问题时一直猛问 */
const IDLE_MS = 1_000;

class ClawPoll implements Held {
  connected = false;
  refused = false;
  private readonly left = new AbortController();
  /** 前面取到的都处理完、也记下收到哪里了 */
  private handled: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly botId: string,
    private readonly login: Credentials,
    /** 扫码的人。别人发来的不收 */
    private readonly person: string,
  ) {}

  async start(): Promise<void> {
    await notify(this.login, 'start').catch((e) => console.warn(`[${LABEL}] start not told`, { botId: this.botId, error: errorForLog(e) }));
    let cursor: string | null = null;
    let waitMs = WAIT_MS;
    let failures = 0;
    while (!this.left.signal.aborted) {
      try {
        cursor ??= await readCursor(this.botId, this.login);
        const began = Date.now();
        const updates: Updates | null = await getUpdates(this.login, cursor, waitMs, this.left.signal).catch((e) => {
          // 到时间没有消息，接着问
          if (e?.name === 'TimeoutError') return null;
          throw e;
        });
        if (this.left.signal.aborted) return;
        failures = 0;
        if (!this.connected) await markWebhookSeen(this.botId);
        this.connected = true;
        this.refused = false;
        if (updates?.longpolling_timeout_ms) waitMs = Math.min(Math.max(updates.longpolling_timeout_ms, 5_000), 60_000);
        const mine = (updates?.msgs ?? []).filter((m) => m.from_user_id === this.person && (m.message_type ?? 1) === 1);
        for (const message of mine) {
          // 回话要带上它，先存好再处理
          if (message.context_token) await saveChatToken(this.botId, this.login, message.context_token);
          const body = JSON.stringify(message);
          // 不等它，接着取：他紧跟着发的几条要能合在一起看
          this.after(deliverHere({ label: LABEL, platform: 'wechat_claw', botId: this.botId }, body, () => ({ [CLAW_SIGNATURE]: signClaw(this.login.token, body) })));
        }
        const next: string | undefined = updates?.get_updates_buf;
        if (next && next !== cursor) {
          cursor = next;
          // 前面的都处理完才记下来：中途重启的话再收一遍，收过的会按编号跳过
          const before = this.handled;
          this.handled = before.then(() => (this.left.signal.aborted ? undefined : saveCursor(this.botId, this.login, next))).catch((e) => console.warn(`[${LABEL}] cursor not saved`, { botId: this.botId, error: errorForLog(e) }));
        }
        if (!mine.length && Date.now() - began < IDLE_MS) await this.pause(IDLE_MS);
      } catch (e) {
        if (this.left.signal.aborted) return;
        this.connected = false;
        const lost = e instanceof LoginLost;
        console.warn(`[${LABEL}] poll failed`, { botId: this.botId, error: errorForLog(e) });
        if (lost) {
          this.refused = true;
          await forgetWebhookSeen(this.botId);
          await tellLoggedOut(this.botId);
        }
        await this.pause(lost ? LOST_MS : Math.min(1000 * 2 ** ++failures, MAX_WAIT_MS));
      }
    }
  }

  private after(work: Promise<void>): void {
    this.handled = Promise.all([this.handled, work]);
  }

  stop(): void {
    if (this.left.signal.aborted) return;
    this.left.abort();
    this.connected = false;
    void notify(this.login, 'stop').catch(() => undefined);
  }

  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.left.signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      timer.unref?.();
      this.left.signal.addEventListener('abort', done);
      if (this.left.signal.aborted) done();
    });
  }
}

const polls = holdSockets(
  'wechat_claw',
  // 不在这里查他还是不是管理员：很久没登录的查不出来，会把提醒悄悄停掉
  (bot) => (loginOf(bot).token && personIn(bot) ? JSON.stringify([loginOf(bot), personIn(bot)]) : null),
  (bot) => new ClawPoll(bot.id, loginOf(bot), personIn(bot)),
);

export const syncClawPolls = polls.sync;
