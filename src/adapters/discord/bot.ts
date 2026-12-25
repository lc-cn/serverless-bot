import { Bot } from '@/core/bot';
import { platformFetch } from '@/lib/http/platform-fetch';
import { extrasOf } from '@/lib/bots/reply-extras';
import { splitText } from '@/lib/shared/split-text';
import type { BotEvent } from '@/types';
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

interface DiscordInteraction {
  id?: string;
  token?: string;
  application_id?: string;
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
      // 交互接口的路径里带有令牌，不写进日志
      const safePath = path.replace(/^(\/webhooks\/[^/]+\/)[^/]+/, '$1***');
      console.error('[Discord] API call failed', { method, path: safePath, error });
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
      }
    }
    return content;
  }

  /** 按长度拆成几条，图片和按钮放在最后一条；没有内容时返回空数组 */
  private toBodies(message: Message): Record<string, unknown>[] {
    const content = this.toContent(message);
    const { image, buttons } = extrasOf(message);
    if (!content && !image) return [];
    // 每行最多 5 个按钮
    const rows = Array.from({ length: Math.ceil(buttons.length / 5) }, (_, i) => ({
      type: 1,
      components: buttons
        .slice(i * 5, i * 5 + 5)
        .map(({ text, url }) => (url ? { type: 2, style: 5, label: text, url } : { type: 2, style: 2, label: text, custom_id: text })),
    }));
    const extras = { ...(image ? { embeds: [{ image: { url: image } }] } : {}), ...(rows.length ? { components: rows } : {}) };
    return splitText(content, MAX_CONTENT).map((part, i, all) => ({ ...(part ? { content: part } : {}), ...(i === all.length - 1 ? extras : {}) }));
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
    for (const body of bodies) {
      const result = await this.withoutBadImage(body, (b) => this.callApi<{ id: string }>('POST', `/channels/${channelId}/messages`, b));
      messageId = result.id;
    }
    return { success: true, messageId };
  }

  /**
   * 回复斜杠命令和按钮。收到时已先应答“正在思考”，第一条回复要改写它，之后的才是新消息。
   * 参考 https://docs.discord.com/developers/interactions/receiving-and-responding
   */
  async reply(event: BotEvent, message: Message): Promise<SendResult> {
    const it = event.raw as DiscordInteraction | undefined;
    if (event.type !== 'message' || !it?.token || !it.application_id || !it.id) {
      return super.reply(event, message);
    }
    const bodies = this.toBodies(message);
    if (!bodies.length) return { success: false, error: '没有可发送的文字内容' };
    const base = `/webhooks/${it.application_id}/${it.token}`;
    try {
      let messageId: string | undefined;
      for (const body of bodies) {
        const first = !this.answered.has(it.id);
        const result = await this.withoutBadImage(body, (b) => (first ? this.editOriginal(base, b) : this.callApi<{ id: string }>('POST', base, b)));
        this.markAnswered(it.id);
        messageId = result?.id;
      }
      return { success: true, messageId };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  }

  /** “正在思考”刚发出、Discord 还没处理完时会返回 404，稍等再试一次 */
  private async editOriginal(base: string, body: Record<string, unknown>): Promise<{ id: string }> {
    const path = `${base}/messages/@original`;
    try {
      return await this.callApi('PATCH', path, body);
    } catch (error) {
      if (!String(error).includes('Discord API error: 404')) throw error;
      await new Promise((r) => setTimeout(r, 1000));
      return this.callApi('PATCH', path, body);
    }
  }

  private markAnswered(id: string) {
    this.answered.add(id);
    // 令牌 15 分钟后失效，不需要一直记着
    if (this.answered.size > 500) this.answered.delete(this.answered.values().next().value!);
  }

  /** 没有流程回复时撤掉“正在思考”，否则会一直显示 */
  async finishEvent(event: BotEvent): Promise<void> {
    const it = event.raw as DiscordInteraction | undefined;
    if (!it?.token || !it.application_id || !it.id || this.answered.has(it.id)) return;
    this.markAnswered(it.id);
    await this.callApi('DELETE', `/webhooks/${it.application_id}/${it.token}/messages/@original`).catch(() => {});
  }

  async sendMessage(target: SendTarget, message: Message): Promise<SendResult> {
    try {
      const bodies = this.toBodies(message);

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

  async handleFriendRequest(flag: string, approve: boolean, remark?: string): Promise<boolean> {
    return true;
  }

  async handleGroupRequest(flag: string, approve: boolean, reason?: string): Promise<boolean> {
    return true;
  }

  async recallMessage(messageId: string): Promise<boolean> {
    return false;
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
