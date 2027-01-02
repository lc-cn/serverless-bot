import { pathForLog } from '@/lib/shared/log-privacy';
import { Bot } from '@/core/bot';
import { platformFetch } from '@/lib/http/platform-fetch';
import { callbackOf, extrasOf } from '@/lib/bots/reply-extras';
import { splitText } from '@/lib/shared/split-text';
import { isGatewayEvent, isGatewayMessage } from './gateway';
import { EPHEMERAL, isChinese, isConversation, isHidden, isManager, sayButton, type Interaction } from './interaction';
import type { ActionFailure, ActionResult, BotEvent, GroupAccess, MemberRole } from '@/types';
import {
  Message,
  SendResult,
  SendTarget,
  User,
  UserDetail,
  Group,
  GroupDetail,
  BotConfig,
} from '@/types';

/** Discord 单条消息的字符上限 */
const MAX_CONTENT = 2000;

/** 服务器和频道的资料记这么久 */
const LOOK_MS = 5 * 60_000;
const MAX_LOOKS = 200;
/** “正在输入”显示 10 秒 */
const TYPING_EVERY_MS = 8_000;
const TYPING_MAX_MS = 2 * 60_000;
/** 禁言最长 28 天 */
const MAX_MUTE_SEC = 28 * 24 * 60 * 60;
const ADMINISTRATOR = BigInt(1 << 3);
const MANAGE_ROLES = BigInt(1 << 28);
const bit = (n: number) => BigInt(1) << BigInt(n);
/** 移出成员、封禁、管理服务器、管理消息、禁言成员：有其中一项就是管理的人，不当成普通成员处罚 */
const MODERATES = ADMINISTRATOR | bit(1) | bit(2) | bit(5) | bit(13) | bit(40);
const ABILITY_BITS = { speak: bit(11), delete: bit(13), mute: bit(40), remove: bit(1) } as const;
const permissionsOf = (roles: { permissions: string }[]) => roles.reduce((sum, r) => sum | BigInt(r.permissions), BigInt(0));

/** Discord 说的编号：https://docs.discord.com/developers/topics/opcodes-and-status-codes */
function whyNot(error: unknown): ActionFailure {
  const text = String(error);
  if (/"code": ?(50013|50001)\b/.test(text)) return 'no_permission';
  if (/"code": ?(10007|10013)\b/.test(text)) return 'gone';
  return text.includes('Discord API error: 429') ? 'too_fast' : 'failed';
}

/** 应用在开发者后台的资料 */
export type DiscordApp = {
  id: string;
  name: string;
  verify_key: string;
  interactions_endpoint_url?: string | null;
  event_webhooks_url?: string | null;
  /** 1 主人关了，2 开着，3 Discord 因为总是发不到关了 */
  event_webhooks_status?: number;
  /** 装进了几个服务器，大约数 */
  approximate_guild_count?: number;
  bot?: { username?: string };
  /** 开了哪些要申请的权限，见 discord-socket.ts */
  flags?: number;
};
type Localized = Record<string, string> | null;
export type DiscordCommand = {
  id: string;
  name: string;
  type?: number;
  description?: string;
  guild_id?: string;
  name_localizations?: Localized;
  description_localizations?: Localized;
};
type Guild = {
  name?: string;
  owner_id: string;
  system_channel_id: string | null;
  roles: { id: string; name: string; permissions: string; tags?: { bot_id?: string } }[];
};
export type DiscordRole = { id: string; name: string };

/** 流程里填的编号会拼进地址，只认数字 */
function snowflake(value: unknown, what: string): string {
  const id = String(value ?? '').trim();
  if (!/^\d{1,20}$/.test(id)) throw new Error(`没有${what}`);
  return id;
}

/**
 * Discord Bot 实现
 */
export class DiscordBot extends Bot {
  private token: string;
  private apiBase: string = 'https://discord.com/api/v10';
  /** 已经回复过的交互；进程内记录，用来决定是修改“正在思考”还是追加一条 */
  private answered = new Set<string>();

  constructor(config: BotConfig) {
    super(config.id, 'discord', config.name, config.config, config.ownerId);
    this.token = (config.config.token as string) || '';
  }

  /**
   * 调用 Discord API
   */
  private async callApi<T>(method: string, path: string, body?: unknown): Promise<T> {
    const url = `${this.apiBase}${path}`;

    try {
      const response = await platformFetch(url, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bot ${this.token}`,
        },
        body: body ? JSON.stringify(body) : undefined,
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Discord API error: ${response.status} ${errorText}`);
      }

      const text = await response.text();
      return (text ? JSON.parse(text) : undefined) as T;
    } catch (error) {
      console.error('[Discord] API call failed', { method, path: pathForLog(path), error });
      throw error;
    }
  }

  private toContent(message: Message): string {
    let content = '';
    for (const segment of message) {
      if (segment.type === 'text') {
        content += segment.data.text;
      } else if (segment.type === 'at') {
        content += `<@${segment.data.userId || segment.data.name}>`;
      } else if (['audio', 'video', 'file'].includes(segment.type) && segment.data.url) {
        // Discord 会把网址显示成可以播放或下载的样子
        content += `${content ? '\n' : ''}${segment.data.url}`;
      }
    }
    return content;
  }

  /** 按长度拆成几条，图片和按钮放在最后一条；没有内容时返回空数组。say：留一个“继续说”按钮，已经有同样作用的就不留 */
  private toBodies(message: Message, say?: { locale?: string }): Record<string, unknown>[] {
    const content = this.toContent(message);
    const { image, buttons } = extrasOf(message);
    if (!content && !image) return [];
    // 每行最多 5 个按钮
    const keys: object[] = buttons.map((b) => (b.url ? { type: 2, style: 5, label: b.text, url: b.url } : b.asks ? sayButton(true, b.text) : { type: 2, style: 2, label: b.text, custom_id: callbackOf(b) }));
    if (say && !buttons.some((b) => b.asks)) keys.push(sayButton(isChinese(say.locale, content)));
    const rows = Array.from({ length: Math.ceil(keys.length / 5) }, (_, i) => ({ type: 1, components: keys.slice(i * 5, i * 5 + 5) }));
    const extras = { ...(image ? { embeds: [{ image: { url: image } }] } : {}), ...(rows.length ? { components: rows } : {}) };
    // 内容里可能有客人写的 @everyone，只有主人自己写的群发和定时消息能提醒所有人
    const everyone = message.some((s) => s.type === 'text' && s.data.mentionAll);
    const allowed_mentions = { parse: everyone ? ['users', 'roles', 'everyone'] : ['users'] };
    return splitText(content, MAX_CONTENT).map((part, i, all) => ({ ...(part ? { content: part } : {}), ...(i === all.length - 1 ? extras : {}), allowed_mentions }));
  }

  /** Discord 不收这张图片时，文字和按钮照样要发到。超时的可能已经发出去了，不再发 */
  private async withoutBadImage<T>(body: Record<string, unknown>, send: (body: Record<string, unknown>) => Promise<T>): Promise<T> {
    try {
      return await send(body);
    } catch (error) {
      const { embeds, ...rest } = body;
      if (!embeds || !rest.content || !String(error).includes('Discord API error: 400')) throw error;
      return send(rest);
    }
  }

  private async sendToChannel(channelId: string, bodies: Record<string, unknown>[]): Promise<SendResult> {
    let messageId: string | undefined;
    for (const [i, body] of bodies.entries()) {
      const send = (x: Record<string, unknown>) => this.withoutBadImage(x, (b) => this.callApi<{ id: string }>('POST', `/channels/${channelId}/messages`, b));
      const result = await send(body).catch((error) => {
        // 频道里不让它看以前的消息时不能引用，直接发
        const { message_reference, ...rest } = body;
        if (!message_reference || !String(error).includes('Discord API error: 400')) throw error;
        return send(rest);
      }).catch((error) => {
        if (!i) throw error;
        // 前面几段已经发出去了
        const text = (some: Record<string, unknown>[]) => some.map((x) => x.content ?? '').join('\n');
        return { error: String(error), partial: { sent: text(bodies.slice(0, i)), unsent: text(bodies.slice(i)) } };
      });
      if ('error' in result) return { success: false, ...result };
      messageId = result.id;
      this.remember(messageId, channelId);
    }
    return { success: true, messageId };
  }

  /**
   * 回复斜杠命令和按钮。收到时已先应答“正在思考”，第一条回复要改写它，之后的才是新消息。
   * 参考 https://docs.discord.com/developers/interactions/receiving-and-responding
   */
  async reply(event: BotEvent, message: Message): Promise<SendResult> {
    // 刚把机器人装进自己账号的人，发私信给他
    if (event.happening === 'follow') return this.sendMessage({ type: 'private', userId: event.sender.userId }, message);
    if (event.type === 'message' && isGatewayMessage(event.raw)) return this.answerPosted(event, event.raw.d.channel_id, message);
    const it = event.raw as Interaction | undefined;
    if (event.type !== 'message' || !it?.token || !it.application_id || !it.id) {
      return super.reply(event, message);
    }
    const bodies = this.toBodies(message, isConversation(it) ? { locale: it.locale } : undefined);
    const hidden = isHidden(it);
    if (!bodies.length) return { success: false, error: '没有可发送的文字内容' };
    const base = `/webhooks/${it.application_id}/${it.token}`;
    try {
      let messageId: string | undefined;
      for (const body of bodies) {
        const first = !this.answered.has(it.id);
        const result = await this.withoutBadImage(body, (b) => (first ? this.onOriginal<{ id: string }>('PATCH', base, b) : this.callApi<{ id: string }>('POST', base, hidden ? { ...b, flags: EPHEMERAL } : b)));
        this.markAnswered(it.id);
        messageId = result?.id;
        if (messageId && it.channel_id && !hidden) this.remember(messageId, it.channel_id);
      }
      return { success: true, messageId };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  }

  /** 已经引用过的，一条消息只引用一次 */
  private quoted = new WeakSet<BotEvent>();

  /** 回普通消息：服务器里人多，第一条引用对方的话 */
  private async answerPosted(event: BotEvent, channelId: string, message: Message): Promise<SendResult> {
    const bodies = this.toBodies(message);
    if (!bodies.length) return { success: false, error: '没有可发送的文字内容' };
    if (event.subType === 'group' && !this.quoted.has(event)) {
      this.quoted.add(event);
      const { allowed_mentions, ...first } = bodies[0] as { allowed_mentions: object };
      bodies[0] = { ...first, allowed_mentions: { ...allowed_mentions, replied_user: true }, message_reference: { message_id: (event as { messageId?: string }).messageId, fail_if_not_exists: false } };
    }
    return this.sendToChannel(channelId, bodies).catch((error) => ({ success: false, error: String(error) }));
  }

  /** 先查记下的；查不到时返回 null，过一会儿再查 */
  private looks = new Map<string, { at: number; found: Promise<unknown> }>();
  private look<T>(path: string): Promise<T | null> {
    const known = this.looks.get(path);
    if (known && Date.now() - known.at < LOOK_MS) return known.found as Promise<T | null>;
    const found = this.callApi<T>('GET', path).catch(() => null);
    this.looks.delete(path);
    const entry = { at: Date.now(), found };
    this.looks.set(path, entry);
    // 没查到的只记几秒，免得一次网络问题影响太久
    void found.then((x) => x === null && (entry.at = Date.now() - LOOK_MS + 5_000));
    if (this.looks.size > MAX_LOOKS) this.looks.delete(this.looks.keys().next().value!);
    return found;
  }
  private lookGuild(id: string): Promise<Guild | null> {
    return this.look(`/guilds/${id}`);
  }

  /** 普通消息里没有频道名，也没写对方是不是管理员；进出服务器的通知没说该在哪个频道说话 */
  async completeEvent(event: BotEvent): Promise<void> {
    const { raw } = event;
    if (event.type === 'request' || !isGatewayEvent(raw) || !raw.d.guild_id) return;
    const guild = await this.lookGuild(raw.d.guild_id);
    event.guildName = guild?.name;
    this.guildOfChannel.set(raw.d.guild_id, raw.d.guild_id);
    if (event.type === 'message' && event.groupId) this.guildOfChannel.set(event.groupId, raw.d.guild_id);
    if (event.type === 'notice') {
      // 服务器没有设“系统消息频道”时，不知道往哪里说话，流程不处理
      if (guild?.system_channel_id) event.groupId = guild.system_channel_id;
      else event.happening = undefined;
    }
    if (event.groupId) event.groupName = (await this.look<{ name?: string }>(`/channels/${event.groupId}`))?.name;
    if (!guild || event.type !== 'message' || !isGatewayMessage(raw)) return;
    const mine = new Set([raw.d.guild_id, ...(raw.d.member?.roles ?? [])]);
    if (event.sender.userId === guild.owner_id) event.sender.role = 'owner';
    else if (guild.roles.some((r) => mine.has(r.id) && isManager(r.permissions))) event.sender.role = 'admin';
    // 加机器人时 Discord 会建一个同名的身份组，很多人 @ 的是它
    const nameRoles = (text: string) =>
      text
        .replace(/<@&(\d+)>/g, (all, id: string) => {
          const role = guild.roles.find((r) => r.id === id);
          return !role ? all : role.tags?.bot_id === raw.me ? '' : `@${role.name}`;
        })
        .trim();
    event.rawContent = nameRoles(event.rawContent);
    event.content = event.content
      .map((seg) => (seg.type === 'text' ? { ...seg, data: { ...seg.data, text: nameRoles(String(seg.data.text)) } } : seg))
      .filter((seg) => seg.type !== 'text' || seg.data.text);
  }

  async isAddressed(event: BotEvent): Promise<boolean> {
    const { raw } = event;
    if (event.subType !== 'group' || !isGatewayMessage(raw)) return true;
    const { me, d } = raw;
    if (d.mentions?.some((u) => u.id === me) || d.referenced_message?.author?.id === me) return true;
    if (!d.mention_roles?.length || !d.guild_id) return false;
    const own = (await this.lookGuild(d.guild_id))?.roles.find((r) => r.tags?.bot_id === me);
    return Boolean(own && d.mention_roles.includes(own.id));
  }

  /** 命令和按钮有 Discord 自己的“正在思考” */
  startTyping(event: BotEvent): () => void {
    if (event.type !== 'message' || !isGatewayMessage(event.raw)) return () => undefined;
    const path = `/channels/${event.raw.d.channel_id}/typing`;
    const show = () => void this.callApi('POST', path).catch(() => undefined);
    show();
    const started = Date.now();
    const timer = setInterval(() => (Date.now() - started > TYPING_MAX_MS ? clearInterval(timer) : show()), TYPING_EVERY_MS);
    return () => clearInterval(timer);
  }

  /** 刚把机器人装进自己的账号，和第一次打开聊天一样 */
  isGreeting(event: BotEvent): boolean {
    return event.happening === 'follow' || super.isGreeting(event);
  }

  /** “正在思考”刚发出、Discord 还没处理完时会返回 404，稍等再试一次 */
  private async onOriginal<T>(method: 'PATCH' | 'DELETE', base: string, body?: Record<string, unknown>): Promise<T> {
    const path = `${base}/messages/@original`;
    try {
      return await this.callApi(method, path, body);
    } catch (error) {
      if (!String(error).includes('Discord API error: 404')) throw error;
      await new Promise((r) => setTimeout(r, 1000));
      return this.callApi(method, path, body);
    }
  }

  private markAnswered(id: string) {
    this.answered.add(id);
    // 令牌 15 分钟后失效，不需要一直记着
    if (this.answered.size > 500) this.answered.delete(this.answered.values().next().value!);
  }

  /** 没有流程回复时撤掉“正在思考”，否则会一直显示 */
  async finishEvent(event: BotEvent): Promise<void> {
    const it = event.raw as Interaction | undefined;
    if (!it?.token || !it.application_id || !it.id || this.answered.has(it.id)) return;
    this.markAnswered(it.id);
    await this.onOriginal('DELETE', `/webhooks/${it.application_id}/${it.token}`).catch(() => {});
  }

  async sendMessage(target: SendTarget, message: Message): Promise<SendResult> {
    try {
      // Discord 不把普通私信交给机器人，对方要点按钮才能接着说
      const bodies = this.toBodies(message, target.type === 'private' ? {} : undefined);

      if (!bodies.length) {
        return { success: false, error: 'No text content' };
      }

      if (target.type === 'private') {
        const dmChannel = await this.callApi<any>('POST', '/users/@me/channels', {
          recipient_id: target.userId,
        });
        return await this.sendToChannel(dmChannel.id, bodies);
      } else if (target.type === 'group') {
        return await this.sendToChannel(String(target.groupId), bodies);
      }

      return { success: false, error: 'Invalid target type' };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  }

  private guildOfChannel = new Map<string, string>();

  /** 流程里的 groupId 是频道编号，查成员和资料要用服务器编号；传进来的已经是服务器编号时原样返回 */
  private async toGuildId(id: string): Promise<string> {
    const known = this.guildOfChannel.get(id);
    if (known) return known;
    const channel = await this.callApi<{ guild_id?: string }>('GET', `/channels/${id}`).catch(() => null);
    if (!channel?.guild_id) return id;
    this.guildOfChannel.set(id, channel.guild_id);
    return channel.guild_id;
  }

  async getUserList(groupId?: string): Promise<User[]> {
    if (!groupId) return [];
    try {
      const members = await this.callApi<any[]>('GET', `/guilds/${await this.toGuildId(groupId)}/members?limit=100`, undefined);
      return members.map((m) => ({
        id: m.user.id,
        name: m.nick || m.user.username,
        role: 'normal' as const,
      }));
    } catch {
      return [];
    }
  }

  async getUserDetail(userId: string, groupId?: string): Promise<UserDetail | null> {
    try {
      let user: any;
      if (groupId) {
        const member = await this.callApi<any>('GET', `/guilds/${await this.toGuildId(groupId)}/members/${userId}`, undefined);
        user = member.user;
      } else {
        user = await this.callApi<any>('GET', `/users/${userId}`, undefined);
      }
      return {
        id: user.id,
        name: user.username,
        nickname: user.global_name || user.username,
        avatar: user.avatar ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=128` : undefined,
        role: 'normal' as const,
      };
    } catch {
      return null;
    }
  }

  async getGroupList(): Promise<Group[]> {
    try {
      const guilds = await this.callApi<any[]>('GET', '/users/@me/guilds', undefined);
      return guilds.map((g) => ({ id: g.id, name: g.name }));
    } catch {
      return [];
    }
  }

  async getGroupDetail(groupId: string): Promise<GroupDetail | null> {
    try {
      const guild = await this.callApi<any>('GET', `/guilds/${await this.toGuildId(groupId)}`, undefined);
      return { id: guild.id, name: guild.name, description: guild.description };
    } catch {
      return null;
    }
  }

  // ==================== 管理服务器：流程里用「调用机器人方法」 ====================
  // 第一个参数填频道或服务器的编号都可以

  /** 给人加上或去掉身份组 */
  async setMemberRole(groupId: string, userId: string, roleId: string, on = true): Promise<void> {
    const guild = await this.toGuildId(snowflake(groupId, '服务器编号'));
    await this.callApi(on ? 'PUT' : 'DELETE', `/guilds/${guild}/members/${snowflake(userId, '成员编号')}/roles/${snowflake(roleId, '身份组')}`);
  }

  private async changeMember(method: string, groupId: string, userId: string, body?: object): Promise<ActionResult> {
    try {
      const guild = await this.toGuildId(snowflake(groupId, '服务器编号'));
      await this.callApi(method, `/guilds/${guild}/members/${snowflake(userId, '成员编号')}`, body);
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: whyNot(error) };
    }
  }

  /** 禁言这么多秒；0 表示解除 */
  async muteMember(groupId: string, userId: string, seconds: number): Promise<boolean> {
    return (await this.tryMute(groupId, userId, seconds)).ok;
  }

  async tryMute(groupId: string, userId: string, seconds: number): Promise<ActionResult> {
    const time = Number(seconds);
    if (!Number.isFinite(time) || time < 0) return { ok: false, reason: 'failed' };
    const until = time ? new Date(Date.now() + Math.min(time, MAX_MUTE_SEC) * 1000 - 1000).toISOString() : null;
    return this.changeMember('PATCH', groupId, userId, { communication_disabled_until: until });
  }

  async removeMember(groupId: string, userId: string): Promise<boolean> {
    return (await this.tryRemove(groupId, userId)).ok;
  }

  async tryRemove(groupId: string, userId: string): Promise<ActionResult> {
    return this.changeMember('DELETE', groupId, userId);
  }

  /** groupId 是消息所在的频道 */
  async tryRecall(groupId: string, messageId: string): Promise<ActionResult> {
    return this.deleteMessage(groupId, messageId).then(
      () => ({ ok: true }),
      // 已经有人删掉了
      (error) => (/"code": ?10008\b/.test(String(error)) ? { ok: true } : { ok: false, reason: whyNot(error) }),
    );
  }

  isMemberSpeech(event: BotEvent): boolean {
    return event.type === 'message' && event.subType === 'group' && isGatewayMessage(event.raw);
  }

  async memberRole(event: BotEvent): Promise<MemberRole> {
    if (!this.isMemberSpeech(event) || !isGatewayMessage(event.raw)) return 'unknown';
    const { guild_id, member } = event.raw.d;
    const guild = guild_id ? await this.lookGuild(guild_id) : null;
    if (!guild) return 'unknown';
    if (event.sender.userId === guild.owner_id) return 'owner';
    if (!member?.roles) return 'unknown';
    // 刚建的身份组还没读到，不知道它有什么权限
    if (member.roles.some((id) => !guild.roles.some((r) => r.id === id))) return 'unknown';
    const mine = new Set([guild_id, ...member.roles]);
    return permissionsOf(guild.roles.filter((r) => mine.has(r.id))) & MODERATES ? 'admin' : 'normal';
  }

  /** 只看身份组，不看个别频道另外设的权限 */
  async checkAccess(communityId: string): Promise<GroupAccess> {
    try {
      const id = snowflake(communityId, '服务器编号');
      const me = await this.callApi<{ id: string }>('GET', '/users/@me');
      const [guild, member] = await Promise.all([this.callApi<Guild>('GET', `/guilds/${id}`), this.callApi<{ roles: string[] }>('GET', `/guilds/${id}/members/${me.id}`)]);
      // 主人刚改的权限马上用得上
      this.looks.set(`/guilds/${id}`, { at: Date.now(), found: Promise.resolve(guild) });
      const mine = new Set([id, ...member.roles]);
      const own = permissionsOf(guild.roles.filter((r) => mine.has(r.id)));
      const can = (need: bigint) => guild.owner_id === me.id || Boolean(own & (ADMINISTRATOR | need));
      return {
        state: 'in',
        can: { hear: this.config.receive === 'socket', ...Object.fromEntries(Object.entries(ABILITY_BITS).map(([key, need]) => [key, can(need)])) },
      };
    } catch (error) {
      return { state: /"code": ?(10004|50001)\b/.test(String(error)) ? 'out' : 'unknown', can: {} };
    }
  }

  async listCommunityIds(): Promise<string[] | null> {
    try {
      const ids: string[] = [];
      for (;;) {
        const page = await this.callApi<{ id: string }[]>('GET', `/users/@me/guilds?limit=200${ids.length ? `&after=${ids.at(-1)}` : ''}`);
        ids.push(...page.map((g) => g.id));
        if (page.length < 200) return ids;
      }
    } catch {
      return null;
    }
  }

  /** 开一个讨论串，返回它的编号，可以当成频道往里发。messageId：从这条消息开始 */
  async startThread(channelId: string, name: string, messageId?: string): Promise<string> {
    const channel = snowflake(channelId, '频道编号');
    const title = Array.from(String(name).trim()).slice(0, 100).join('');
    if (!title) throw new Error('没有讨论串的名字');
    const thread = messageId
      ? await this.callApi<{ id: string }>('POST', `/channels/${channel}/messages/${snowflake(messageId, '消息编号')}/threads`, { name: title })
      : await this.callApi<{ id: string }>('POST', `/channels/${channel}/threads`, { name: title, type: 11 });
    return thread.id;
  }

  /** 给消息加一个表情；服务器自己的表情写成 名字:编号 */
  async addReaction(channelId: string, messageId: string, emoji: string): Promise<void> {
    await this.callApi('PUT', `/channels/${snowflake(channelId, '频道编号')}/messages/${snowflake(messageId, '消息编号')}/reactions/${encodeURIComponent(String(emoji).trim())}/@me`);
  }

  async deleteMessage(channelId: string, messageId: string): Promise<void> {
    await this.callApi('DELETE', `/channels/${snowflake(channelId, '频道编号')}/messages/${snowflake(messageId, '消息编号')}`);
  }

  /** 机器人能发给别人的身份组：不是系统管理的，而且排在它自己的下面 */
  async listAssignableRoles(groupId: string): Promise<DiscordRole[]> {
    type Role = DiscordRole & { position: number; managed: boolean; permissions: string };
    const guild = await this.toGuildId(snowflake(groupId, '服务器编号'));
    const [roles, me] = await Promise.all([this.callApi<Role[]>('GET', `/guilds/${guild}/roles`), this.callApi<{ id: string }>('GET', '/users/@me')]);
    const mine = new Set((await this.callApi<{ roles: string[] }>('GET', `/guilds/${guild}/members/${me.id}`)).roles);
    const own = roles.filter((x) => mine.has(x.id) || x.id === guild);
    if (!own.some((x) => BigInt(x.permissions) & (ADMINISTRATOR | MANAGE_ROLES))) return [];
    const top = Math.max(...own.map((x) => x.position));
    return roles
      .filter((x) => x.id !== guild && !x.managed && x.position < top)
      .sort((a, b) => b.position - a.position)
      .map(({ id, name }) => ({ id, name }));
  }

  // ==================== 应用设置 ====================

  getApp(): Promise<DiscordApp> {
    return this.callApi('GET', '/applications/@me');
  }

  /** 长连接该连哪里，今天还能登录几次 */
  getGateway(): Promise<{ url: string; session_start_limit: { remaining: number } }> {
    return this.callApi('GET', '/gateway/bot');
  }

  editApp(changes: Record<string, unknown>): Promise<DiscordApp> {
    return this.callApi('PATCH', '/applications/@me', changes);
  }

  private commandsPath = (appId: string, guildId?: string) =>
    `/applications/${appId}${guildId ? `/guilds/${snowflake(guildId, '服务器编号')}` : ''}/commands`;

  listCommands(appId: string, guildId?: string): Promise<DiscordCommand[]> {
    return this.callApi('GET', `${this.commandsPath(appId, guildId)}?with_localizations=true`);
  }

  /** 同名的会被换掉 */
  saveCommand(appId: string, command: object, guildId?: string): Promise<DiscordCommand> {
    return this.callApi('POST', this.commandsPath(appId, guildId), command);
  }

  async deleteCommand(appId: string, commandId: string, guildId?: string): Promise<void> {
    await this.callApi('DELETE', `${this.commandsPath(appId, guildId)}/${snowflake(commandId, '命令编号')}`);
  }

  async handleFriendRequest(flag: string, approve: boolean, remark?: string): Promise<boolean> {
    return true;
  }

  async handleGroupRequest(flag: string, approve: boolean, reason?: string): Promise<boolean> {
    return true;
  }

  /** 发出去的消息在哪个频道；进程内记录，撤回时要用 */
  private channelOfMessage = new Map<string, string>();

  private remember(messageId: string, channelId: string) {
    this.channelOfMessage.set(messageId, channelId);
    if (this.channelOfMessage.size > 1000) this.channelOfMessage.delete(this.channelOfMessage.keys().next().value!);
  }

  /** 普通消息或右键一条消息触发的，删的是那条消息；否则删机器人这次启动以后发的。别的用 deleteMessage，要写明频道 */
  async recallMessage(messageId: string, event?: BotEvent): Promise<boolean> {
    if (event?.type === 'message' && event.messageId === messageId && isGatewayMessage(event.raw)) {
      return this.deleteMessage(event.raw.d.channel_id, messageId).then(() => true, () => false);
    }
    const it = event?.type === 'message' && event.messageId === messageId ? (event.raw as Interaction | undefined) : undefined;
    const target = it?.type === 2 && it.data?.type === 3 ? it.data.target_id : undefined;
    if (target && it?.channel_id) return this.deleteMessage(it.channel_id, target).then(() => true, () => false);
    const channelId = this.channelOfMessage.get(messageId);
    if (!channelId) return false;
    return this.deleteMessage(channelId, messageId).then(() => true, () => false);
  }

  async getLoginInfo(): Promise<{ userId: string; nickname: string }> {
    try {
      const result = await this.callApi<any>('GET', '/users/@me', undefined);
      return { userId: result.id, nickname: result.username };
    } catch {
      return { userId: '', nickname: '' };
    }
  }
}
