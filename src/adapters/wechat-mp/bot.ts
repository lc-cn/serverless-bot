import { Bot } from '@/core/bot';
import { wechatMpPassiveReplyStorage } from '@/lib/runtime/wechat-mp-passive-context';
import { outboundFetch } from '@/lib/http/outbound-fetch';
import { platformFetch } from '@/lib/http/platform-fetch';
import type { BotConfig, Message, SendResult, SendTarget, User, UserDetail, Group, GroupDetail } from '@/types';
import type { BotEvent } from '@/types';
import { splitText, utf8Bytes } from '@/lib/shared/split-text';

/** 微信文本消息的长度上限（字节） */
const MAX_TEXT_BYTES = 2048;

/** 凭证失效：公众号的其他系统重新获取过，旧的就不能用了 */
const STALE_TOKEN = [40001, 40014, 42001];

const tokenCache = new Map<string, { token: string; expiresAt: number }>();

/**
 * 微信公众号：客服消息接口发文本（需用户在 48 小时内有互动）。
 * @see https://developers.weixin.qq.com/doc/offiaccount/Message_Management/Service_Center_messages.html
 */
export class WechatMpBot extends Bot {
  private appId: string;
  private appSecret: string;

  constructor(config: BotConfig) {
    super(config.id, 'wechat_mp', config.name, config.config, config.ownerId);
    const c = config.config || {};
    this.appId = String(c.appId || '').trim();
    this.appSecret = String(c.appSecret || '').trim();
  }

  private async getAccessToken(): Promise<string> {
    if (!this.appId || !this.appSecret) {
      throw new Error('appId / appSecret missing');
    }
    const now = Date.now();
    // 密钥也要算进键里，否则填错密钥的机器人会用上别人的凭证
    const key = `${this.appId}:${this.appSecret}`;
    const hit = tokenCache.get(key);
    if (hit && hit.expiresAt > now + 60_000) {
      return hit.token;
    }
    const url = `https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=${encodeURIComponent(this.appId)}&secret=${encodeURIComponent(this.appSecret)}`;
    const res = await platformFetch(url, {}, outboundFetch);
    const j = (await res.json()) as { access_token?: string; expires_in?: number; errmsg?: string; errcode?: number };
    if (!j.access_token) {
      throw new Error(j.errmsg || `WeChat token error ${j.errcode}`);
    }
    const expiresIn = Number(j.expires_in) || 7200;
    tokenCache.set(key, { token: j.access_token, expiresAt: now + expiresIn * 1000 });
    return j.access_token;
  }

  /** 发一段文字；凭证失效时重新获取，再发一次 */
  private async sendCustomText(openid: string, content: string): Promise<{ errcode?: number; errmsg?: string }> {
    for (let retried = false; ; retried = true) {
      const token = await this.getAccessToken();
      const res = await platformFetch(
        `https://api.weixin.qq.com/cgi-bin/message/custom/send?access_token=${encodeURIComponent(token)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify({ touser: openid, msgtype: 'text', text: { content } }),
        },
        outboundFetch,
      );
      const result = (await res.json()) as { errcode?: number; errmsg?: string };
      if (retried || !STALE_TOKEN.includes(result.errcode ?? 0)) return result;
      const key = `${this.appId}:${this.appSecret}`;
      // 同时发的另一条可能已经换过新的
      if (tokenCache.get(key)?.token === token) tokenCache.delete(key);
    }
  }

  private static segmentsToText(message: Message): string {
    const parts: string[] = [];
    for (const seg of message) {
      if (seg.type === 'text') {
        parts.push((seg.data as { text?: string }).text ?? '');
      } else if (seg.type === 'at') {
        parts.push(`@${(seg.data as { userId?: string }).userId || ''}`);
      }
    }
    return parts.join('').trim();
  }

  isGreeting(event: BotEvent): boolean {
    return (event.raw as { Event?: string } | undefined)?.Event === 'subscribe';
  }

  /** 关注、点菜单等事件也能回复，不只是消息 */
  async reply(event: BotEvent, message: Message): Promise<SendResult> {
    const openid = (event.raw as { FromUserName?: string } | undefined)?.FromUserName;
    if (!openid) return super.reply(event, message);
    return this.sendMessage({ type: 'private', userId: openid }, message);
  }

  async sendMessage(target: SendTarget, message: Message): Promise<SendResult> {
    try {
      if (target.type !== 'private' || !target.userId) {
        return { success: false, error: 'WeChat MP only supports replying by user openid (private)' };
      }
      const content = WechatMpBot.segmentsToText(message);
      if (!content) {
        return { success: false, error: 'Empty or unsupported message (text only)' };
      }

      const passive = wechatMpPassiveReplyStorage.getStore();
      if (passive?.open && target.userId === passive.inboundFields.FromUserName) {
        // 一次响应只能带一条消息，多条回复合并成一条；放不下时改走客服消息接口
        const merged = passive.text ? `${passive.text}\n${content}` : content;
        if (utf8Bytes(merged) <= MAX_TEXT_BYTES) {
          passive.text = merged;
          return { success: true };
        }
      }

      for (const part of splitText(content, MAX_TEXT_BYTES, utf8Bytes)) {
        const j = await this.sendCustomText(target.userId, part);
        if (j.errcode === 48001) {
          return {
            success: false,
            error: '回复超过了微信 5 秒的等待时间或长度上限，需要客服消息接口才能补发，这个公众号没有该权限（48001）',
          };
        }
        if (j.errcode != null && j.errcode !== 0) {
          return { success: false, error: j.errmsg || `errcode ${j.errcode}` };
        }
      }
      return { success: true };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error('[WechatMp] sendMessage failed', msg);
      return { success: false, error: msg };
    }
  }

  async getUserList(_groupId?: string): Promise<User[]> {
    return [];
  }

  async getUserDetail(_userId: string, _groupId?: string): Promise<UserDetail | null> {
    return null;
  }

  async getGroupList(): Promise<Group[]> {
    return [];
  }

  async getGroupDetail(_groupId: string): Promise<GroupDetail | null> {
    return null;
  }

  async handleFriendRequest(_flag: string, _approve: boolean, _remark?: string): Promise<boolean> {
    return false;
  }

  async handleGroupRequest(_flag: string, _approve: boolean, _reason?: string): Promise<boolean> {
    return false;
  }

  async recallMessage(_messageId: string): Promise<boolean> {
    return false;
  }

  async getLoginInfo(): Promise<{ userId: string; nickname: string }> {
    return { userId: this.appId, nickname: this.name };
  }
}
