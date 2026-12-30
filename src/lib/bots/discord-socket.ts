import { DiscordBot, type DiscordApp } from '@/adapters/discord/bot';
import { GATEWAY_SIGNATURE, GATEWAY_TIMESTAMP, isWorthHandling, signGateway } from '@/adapters/discord/gateway';
import { getKvRedis } from '@/lib/data-layer';
import { getBotsByPlatform, storage } from '@/lib/persistence';
import type { BotConfig } from '@/types';
import { updateBotSettings } from './bot-settings';
import { canHoldSockets, GatewaySocket, holdSockets, type AfterClose, type Payload, type Session } from './gateway-socket';
import { isBotOn } from '@/lib/bots/is-bot-on';

/**
 * 和 Discord 保持一条长连接：频道里的普通消息、私信、别人进出服务器只有这样才收得到。
 * 主人打开后才连；命令和按钮仍由 Discord 推送到接收地址，两边不会重复。
 * https://docs.discord.com/developers/events/gateway
 */

/** 页面上显示的状态。can：这台服务器能不能连；hears、members：Discord 允不允许看普通消息、知道谁进出 */
export type DiscordLive = {
  can: boolean;
  on: boolean;
  state?: 'connected' | 'connecting' | 'refused';
  hears: boolean;
  members: boolean;
};

export const isLive = (bot: Pick<BotConfig, 'platform' | 'config'>) => bot.platform === 'discord' && bot.config.receive === 'socket';

const GUILD_MEMBERS = 1 << 1;
const GUILD_MESSAGES = 1 << 9;
const DIRECT_MESSAGES = 1 << 12;
const MESSAGE_CONTENT = 1 << 15;

/** 应用的权限标记：前一个是 Discord 审核过的，后一个是小机器人自己就能开的 */
const MEMBERS_FLAGS = [1 << 14, 1 << 15];
const CONTENT_FLAGS = [1 << 18, 1 << 19];
/** 接口只收这几个标记，改的时候要原样带上，免得关掉别的 */
const EDITABLE_FLAGS = (1 << 13) | MEMBERS_FLAGS[1] | CONTENT_FLAGS[1];

const has = (app: DiscordApp, flags: number[]) => flags.some((flag) => (app.flags ?? 0) & flag);
const intentsOf = (app: DiscordApp) => GUILD_MESSAGES | DIRECT_MESSAGES | (has(app, MEMBERS_FLAGS) ? GUILD_MEMBERS : 0) | (has(app, CONTENT_FLAGS) ? MESSAGE_CONTENT : 0);

/** 一天能登录的次数有限，用完时 Discord 会让 Token 作废，所以留着这么多不用 */
const SPARE_LOGINS = 100;
const NOT_ALLOWED = 4014;
const SESSION_LOST = [4003, 4007, 4009];
/** Token 不对、加进的服务器太多、参数不对：再连也一样 */
const HOPELESS = [4004, 4010, 4011, 4012, 4013];

/** 同时处理几条；多的排队，太多时先丢没有 @ 机器人的闲聊 */
const AT_ONCE = 4;
const MAX_QUEUE = 200;
/** 最多让几条在一旁等着重试，不占着位置 */
const MAX_ASIDE = 20;

/** 连着几次接不上就换回总地址；连上了却一直接不回原来的会话，才重新登录 */
const GIVE_UP_URL = 3;
const GIVE_UP_SESSION = 4;
/** 权限被拒绝后隔多久才再试 */
const RETRY_INTENTS_MS = 5 * 60_000;

export const discordSessionKey = (botId: string) => `bots:discord-socket:${botId}`;

class DiscordSocket extends GatewaySocket {
  protected readonly label = 'Discord';
  protected readonly sessionKey: string;
  private readonly client: DiscordBot;
  private readonly token: string;
  private intents = 0;
  /** 什么时候因为权限不够被拒绝过；之后只要不用申请的权限 */
  private plain = 0;
  private me = '';
  private queue: Payload[] = [];
  /** 还没处理完的，以及是哪次会话收到的 */
  private pending = new Map<Payload, string | undefined>();
  private busy = new Set<string>();
  private aside = 0;
  /** 连上以后试着接回会话的次数 */
  private resumes = 0;

  constructor(bot: BotConfig) {
    super(bot.id);
    this.client = new DiscordBot(bot);
    this.token = String(bot.config.token);
    this.sessionKey = discordSessionKey(bot.id);
  }

  protected async dial() {
    const { session, token } = this;
    if (session?.me) {
      this.me = session.me;
      this.intents = session.intents ?? 0;
      const url = session.url || (await this.client.getGateway()).url;
      return { url: `${url}/?v=10&encoding=json`, token };
    }
    this.session = null;
    try {
      const [gateway, app] = await Promise.all([this.client.getGateway(), this.client.getApp()]);
      if (gateway.session_start_limit.remaining <= SPARE_LOGINS) throw new Error('今天登录 Discord 的次数快用完了');
      this.intents = this.plain ? GUILD_MESSAGES | DIRECT_MESSAGES : intentsOf(app);
      return { url: `${gateway.url}/?v=10&encoding=json`, token };
    } catch (error) {
      if (/Discord API error: 401/.test(String(error))) this.refused = true;
      throw error;
    }
  }

  protected identity(token: string) {
    return { token, intents: this.intents, properties: { os: 'linux', browser: 'serverless-bot', device: 'serverless-bot' } };
  }

  /** 错开第一次心跳，免得重启后所有机器人一起发 */
  protected firstBeat(interval: number) {
    if (this.session) this.resumes += 1;
    return interval * Math.random();
  }

  protected canKeep({ d }: Payload) {
    return d === true;
  }

  protected afterClose(code: number): AfterClose {
    if (HOPELESS.includes(code)) return 'stop';
    if (code === NOT_ALLOWED) {
      this.session = null;
      if (this.plain) return 'stop';
      this.plain = Date.now();
      return 'now';
    }
    if (SESSION_LOST.includes(code)) this.session = null;
    return 'retry';
  }

  /** Discord 会停用旧的地址，不能一直连它 */
  protected onFailed() {
    // 只是网络不通时留着会话，恢复后还能补上这段时间的消息
    if (this.resumes >= GIVE_UP_SESSION) this.session = null;
    else if (this.failures >= GIVE_UP_URL && this.session) this.session.url = undefined;
  }

  protected handledUpTo(session: Session) {
    const waiting = [...this.pending].filter(([x, id]) => id === session.id && x.s).map(([x]) => x.s! - 1);
    return Math.min(session.seq, ...waiting);
  }

  protected onReady({ t, d }: Payload) {
    this.resumes = 0;
    if (t !== 'READY' || !this.session) return;
    this.me = String(d?.user?.id ?? '');
    this.session.me = this.me;
    this.session.intents = this.intents;
  }

  /** 主人关掉、删除或换了 Token：按 1000 断开后会话就作废了，不用留 */
  stop() {
    this.session = null;
    this.queue = [];
    this.pending.clear();
    super.stop();
    void getKvRedis().del(this.sessionKey).catch(() => {});
  }

  /** 主人在 Discord 后台开了新的权限，重新登录才用得上 */
  useNewIntents(app: DiscordApp) {
    if (!this.connected || this.intents === intentsOf(app)) return;
    if (this.plain && Date.now() - this.plain < RETRY_INTENTS_MS) return;
    this.plain = 0;
    this.relogin();
  }

  /** 正在用的权限；没连上时不知道 */
  allows(intent: number): boolean | undefined {
    return this.connected ? Boolean(this.intents & intent) : undefined;
  }

  protected receive(payload: Payload) {
    if (!isWorthHandling(payload)) return;
    this.queue.push(payload);
    this.pending.set(payload, this.session?.id);
    if (this.queue.length > MAX_QUEUE) {
      const chat = this.queue.findIndex((x) => x.t === 'MESSAGE_CREATE' && x.d.guild_id && !x.d.mentions?.some((u: { id: string }) => u.id === this.me));
      for (const dropped of this.queue.splice(Math.max(chat, 0), 1)) this.pending.delete(dropped);
      console.warn('[Discord] too many messages, dropped one', { botId: this.botId });
    }
    this.pump();
  }

  /** 同一个频道里的一条条来，回答不会前后颠倒 */
  private pump() {
    while (this.busy.size < AT_ONCE) {
      const i = this.queue.findIndex((x) => !this.busy.has(placeOf(x)));
      if (i < 0) return;
      const [payload] = this.queue.splice(i, 1);
      const place = placeOf(payload);
      this.busy.add(place);
      // 链接的预览又长又用不上
      const { embeds: _, components: __, ...d } = payload.d;
      const body = JSON.stringify({ op: 0, t: payload.t, s: payload.s, me: this.me, d });
      let waiting = false;
      const headers = (timestamp: string) => ({ [GATEWAY_TIMESTAMP]: timestamp, [GATEWAY_SIGNATURE]: signGateway(this.token, timestamp, body) });
      // 要等一会儿再试的先让开，不挡住后面的
      const stepAside = () => {
        if (waiting || this.aside >= MAX_ASIDE) return;
        waiting = true;
        this.aside += 1;
        this.busy.delete(place);
        this.pump();
      };
      void this.deliver('discord', body, headers, stepAside).finally(() => {
        if (waiting) this.aside -= 1;
        else this.busy.delete(place);
        this.pending.delete(payload);
        this.pump();
      });
    }
  }
}
const placeOf = ({ d }: Payload) => String(d.channel_id ?? d.guild_id);

const sockets = holdSockets(
  'discord',
  (bot) => (isLive(bot) && bot.config.token ? String(bot.config.token) : null),
  (bot) => new DiscordSocket(bot),
);
export const syncDiscordSockets = sockets.sync;

/** app 查不到时只说连没连上 */
export function liveState(bot: BotConfig, app?: DiscordApp): DiscordLive {
  const socket = sockets.get(bot.id);
  if (app) socket?.useNewIntents(app);
  return {
    can: canHoldSockets(),
    on: isLive(bot),
    ...(isLive(bot) ? { state: socket?.connected ? 'connected' : socket?.refused ? 'refused' : 'connecting' } : {}),
    hears: socket?.allows(MESSAGE_CONTENT) ?? (!app || Boolean(has(app, CONTENT_FLAGS))),
    members: socket?.allows(GUILD_MEMBERS) ?? (!app || Boolean(has(app, MEMBERS_FLAGS))),
  };
}

/** Token 第一段是机器人的编号，换了 Token 也不变 */
const accountOf = (bot: BotConfig) => String(bot.config.token ?? '').split('.')[0];

/** 同一个机器人已经在别处连着；两边都连时每句话会回两遍。套餐到期暂停的也算，续费后它会接着连 */
export async function liveElsewhere(bot: BotConfig): Promise<boolean> {
  return (await getBotsByPlatform('discord')).some((x) => x.id !== bot.id && x.enabled && isLive(x) && accountOf(x) === accountOf(bot));
}

/** 打开或关掉长连接。打开时顺便在 Discord 那边开好要用的权限。有问题时返回 `Api.*` 里的提示键 */
export async function setLive(bot: BotConfig, on: boolean): Promise<{ bot: BotConfig } | { invalid: 'discordLiveUnavailable' | 'discordLiveTwice' }> {
  if (on) {
    if (!canHoldSockets()) return { invalid: 'discordLiveUnavailable' };
    if (await liveElsewhere(bot)) return { invalid: 'discordLiveTwice' };
    await openIntents(new DiscordBot(bot));
    // 以前只收得到 @ 它的，突然每句话都回会打扰别人
    if (!isLive(bot)) await updateBotSettings(bot.id, (old) => ({ ...old, groupMentionOnly: true }));
  }
  // 上面要等 Discord，期间主人可能改了别的，只动这一项
  const latest = (await storage.getBot(bot.id)) ?? bot;
  const { receive: _, ...rest } = latest.config;
  const next: BotConfig = { ...latest, config: on ? { ...rest, receive: 'socket' } : rest, updatedAt: Date.now() };
  await storage.updateBot(next);
  if (on) sockets.forget(bot.id, (socket) => socket.refused);
  await syncDiscordSockets();
  if (on && isBotOn(next)) await sockets.waitFor(bot.id);
  return { bot: next };
}

/** 加进的服务器还不多的机器人，这两个权限不用审核，接口就能开。没开成的在页面上请主人去开 */
export async function openIntents(client: DiscordBot): Promise<void> {
  try {
    const app = await client.getApp();
    const missing = [MEMBERS_FLAGS, CONTENT_FLAGS].reduce((sum, flags) => (has(app, flags) ? sum : sum | flags[1]), 0);
    if (missing) await client.editApp({ flags: ((app.flags ?? 0) & EDITABLE_FLAGS) | missing });
  } catch (e) {
    console.warn('[Discord] open intents failed', e instanceof Error ? e.message : e);
  }
}
