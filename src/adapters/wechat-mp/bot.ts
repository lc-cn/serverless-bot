import { Bot } from '@/core/bot';
import { MAX_PASSIVE_BYTES, wechatMpPassiveReplyStorage, type WechatMpPassiveReplyStore } from '@/lib/runtime/wechat-mp-passive-context';
import { canSendLater, rememberCanSend, saveLate } from '@/lib/runtime/wechat-mp-late';
import { wechatMpErrorText } from '@/lib/bots/wechat-mp-error';
import { outboundFetch } from '@/lib/http/outbound-fetch';
import { platformFetch } from '@/lib/http/platform-fetch';
import type { BotConfig, Message, SendResult, SendTarget, User, UserDetail, Group, GroupDetail } from '@/types';
import type { BotEvent } from '@/types';
import { extrasOf, type ReplyButton } from '@/lib/bots/reply-extras';
import { splitText, utf8Bytes } from '@/lib/shared/split-text';

/** 微信文本消息的长度上限（字节） */
const MAX_TEXT_BYTES = 2048;

/** 凭证失效：公众号的其他系统重新获取过，旧的就不能用了 */
const STALE_TOKEN = [40001, 40014, 42001];

/** 剩下的位置太小时不再拆一小段放进去 */
const MIN_PART_BYTES = 300;

export const WECHAT_MP_HINTS = {
  slow: '（这个问题需要多想一会儿，稍后回复「1」查看答案）',
  more: '（内容较长，回复「1」查看后面的部分）',
};

/** 公众号没有按钮，写成能点的文字：点一下等于对方发了这几个字，或打开网页 */
export function buttonLinks(buttons: ReplyButton[]): string {
  return buttons
    .map(({ text, url }, i) => {
      if (url) return `<a href="${url.replaceAll('"', '%22')}">${text.replace(/[<>]/g, '')}</a>`;
      // 这些字符放进链接里会断开，改成请对方自己回复
      return /[<>"&#%?=]/.test(text) ? `回复「${text}」` : `<a href="weixin://bizmsgmenu?msgmenucontent=${text}&msgmenuid=${i + 1}">${text}</a>`;
    })
    .join('\n');
}

/** 只有一张图片加一两句话时，用图文卡片能直接看到图片 */
const MAX_CARD_TEXT = 100;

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
      throw new Error(wechatMpErrorText(j.errcode, j.errmsg));
    }
    const expiresIn = Number(j.expires_in) || 7200;
    tokenCache.set(key, { token: j.access_token, expiresAt: now + expiresIn * 1000 });
    return j.access_token;
  }

  /** 发一段文字；凭证失效时重新获取，再发一次 */
  private async sendCustomText(openid: string, content: string): Promise<void> {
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
      if (!result.errcode) return;
      if (retried || !STALE_TOKEN.includes(result.errcode)) throw new Error(wechatMpErrorText(result.errcode, result.errmsg));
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

  /** 能随这次响应带走多少就带多少，剩下的等对方再发消息时送达 */
  private async keepForSender(inbound: WechatMpPassiveReplyStore, content: string): Promise<void> {
    let rest = content;
    if (inbound.open) {
      const room = MAX_PASSIVE_BYTES - (inbound.text ? utf8Bytes(inbound.text) + 1 : 0);
      // 前面已经有别的内容时，带链接的整段留到下次，免得把链接切断
      const cutsLink = inbound.text && content.includes('<a ') && utf8Bytes(content) > room;
      if (room >= MIN_PART_BYTES && !cutsLink) {
        const [first, ...others] = splitText(content, room, utf8Bytes);
        inbound.text = inbound.text ? `${inbound.text}\n${first}` : first;
        rest = others.join('\n');
      }
      if (!rest) return;
      inbound.hint = 'more';
    }
    await saveLate(this.id, inbound.inboundFields.FromUserName, rest, inbound.unclaimed);
  }

  async sendMessage(target: SendTarget, message: Message): Promise<SendResult> {
    let partial: SendResult['partial'];
    try {
      if (target.type !== 'private' || !target.userId) {
        return { success: false, error: 'WeChat MP only supports replying by user openid (private)' };
      }
      const text = WechatMpBot.segmentsToText(message);
      const { image, buttons } = extrasOf(message);
      // 拆开长文字时不能把链接切断，单独放在后面一段
      if (text && (image || buttons.length) && utf8Bytes(text) > MAX_PASSIVE_BYTES - 600) {
        const first = await this.sendMessage(target, [{ type: 'text', data: { text } }]);
        return first.success ? this.sendMessage(target, message.filter((s) => s.type === 'image' || s.type === 'buttons')) : first;
      }
      const content = [text, image ? `<a href="${image}">查看图片</a>` : '', buttonLinks(buttons)].filter(Boolean).join('\n');
      if (!content) {
        return { success: false, error: 'Empty or unsupported message (text only)' };
      }

      const inbound = wechatMpPassiveReplyStorage.getStore();
      const isSender = target.userId === inbound?.inboundFields.FromUserName;
      if (inbound?.open && isSender) {
        // 一次响应只能带一条消息，多条回复合并成一条
        const merged = inbound.text ? `${inbound.text}\n${content}` : content;
        if (utf8Bytes(merged) <= MAX_PASSIVE_BYTES) {
          // 之后又加了别的内容就不能用卡片了，按文字发，里面有图片的链接
          if (image && !buttons.length && !inbound.text && text.length <= MAX_CARD_TEXT && !/<a\s/i.test(text)) {
            const [title, ...rest] = text.split('\n');
            inbound.card = { text: merged, title: title || '查看图片', description: rest.join('\n').trim(), image };
          }
          inbound.text = merged;
          return { success: true };
        }
      }
      if (inbound && isSender && (await canSendLater(this.id)) === 'no' && inbound.open) {
        await this.keepForSender(inbound, content);
        return { success: true };
      }

      const parts = splitText(content, MAX_TEXT_BYTES, utf8Bytes);
      try {
        while (parts.length > 0) {
          await this.sendCustomText(target.userId, parts[0]);
          const sent = parts.shift()!;
          partial = { sent: partial ? `${partial.sent}\n${sent}` : sent, unsent: parts.join('\n') };
        }
        if (inbound) await rememberCanSend(this.id, 'yes');
      } catch (e) {
        if (!inbound || !isSender) throw e;
        // 对方发消息来就能随响应送达，不用客服消息接口
        console.warn('[WechatMp] custom message failed, keeping the reply', e instanceof Error ? e.message : e);
        await rememberCanSend(this.id, 'no');
        await this.keepForSender(inbound, parts.join('\n'));
      }
      return { success: true };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error('[WechatMp] sendMessage failed', msg);
      return { success: false, error: msg, partial };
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
