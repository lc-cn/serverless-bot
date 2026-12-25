import { Bot } from '@/core/bot';
import { MAX_PASSIVE_BYTES, wechatMpPassiveReplyStorage, type WechatMpPassiveReplyStore } from '@/lib/runtime/wechat-mp-passive-context';
import { canSendLater, rememberCanSend, saveLate } from '@/lib/runtime/wechat-mp-late';
import type { ChatMenu, MenuItem } from '@/lib/bots/chat-menu';
import { readReplyImage } from '@/lib/bots/reply-images';
import { getKvRedis } from '@/lib/data-layer';
import type { BotConfig, Message, SendResult, SendTarget, User, UserDetail, Group, GroupDetail } from '@/types';
import type { BotEvent } from '@/types';
import { extrasOf, type ReplyButton } from '@/lib/bots/reply-extras';
import { splitText, utf8Bytes } from '@/lib/shared/split-text';
import { WechatMpApi, WechatMpError } from './api';
import { menuFromWechat, menuToWechat } from './menu';

/** 微信文本消息的长度上限（字节） */
const MAX_TEXT_BYTES = 2048;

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

const imageLink = (url: string) => `<a href="${url}">查看图片</a>`;

const withTimeout = <T>(work: Promise<T>, ms: number): Promise<T | null> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), ms)));
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
};

/** 只有一张图片加一两句话时，用图文卡片能直接看到图片 */
const MAX_CARD_TEXT = 100;

/** 上传后的图片微信保存 3 天 */
const KEEP_UPLOADED_SEC = 2.5 * 24 * 60 * 60;
/** 传不上去时（多半是服务器不在 IP 白名单里），过一会儿再试，免得每次回复都等 */
const RETRY_UPLOAD_SEC = 10 * 60;
/** 随响应回复时，时间要留给后面的内容 */
const PASSIVE_UPLOAD_MS = 1_500;

/** 没有权限；菜单还没有设置过 */
const NO_PERMISSION = 48001;
const NO_MENU = 46003;
const WRONG_ACCOUNT_TYPE = 40200;
/** 有权限，只是没有这个人，或者他没有在聊天 */
const WRONG_PERSON = [40003, 45015, 45080, 45081];

/** 微信开放了哪些接口；null 表示没查到。随响应回复不用接口，所有公众号都行 */
export type WechatMpAbilities = { menu: boolean | null; push: boolean | null; error?: string };

/**
 * 微信公众号：随响应回复，或用客服消息接口发送（要认证，并且对方 48 小时内有互动）。
 * @see https://developers.weixin.qq.com/doc/offiaccount/Message_Management/Service_Center_messages.html
 */
export class WechatMpBot extends Bot {
  private api: WechatMpApi;

  constructor(config: BotConfig) {
    super(config.id, 'wechat_mp', config.name, config.config, config.ownerId);
    const c = config.config || {};
    this.api = new WechatMpApi(String(c.appId || '').trim(), String(c.appSecret || '').trim());
  }

  /** 发一条客服消息 */
  private async sendCustom(openid: string, body: { msgtype: 'text'; text: { content: string } } | { msgtype: 'image'; image: { media_id: string } }): Promise<void> {
    await this.api.post('message/custom/send', { touser: openid, ...body });
  }

  /** 把回复里的图片传到微信，换成编号，这样对方直接看到图片。不是本站的图片，或传不上去时返回 null，改用链接 */
  private async uploadReplyImage(url: string): Promise<string | null> {
    const id = /\/api\/reply-images\/([a-f0-9]{32}\.jpg)$/.exec(url)?.[1];
    if (!id) return null;
    const key = `wechat:media:${this.api.appId}:${id}`;
    const failedKey = `wechat:no-upload:${this.id}`;
    try {
      const kv = getKvRedis();
      const saved = await kv.get<string>(key);
      if (saved) return saved;
      if (await kv.get(failedKey)) return null;
      const jpeg = await readReplyImage(id);
      if (!jpeg) return null;
      try {
        const mediaId = await this.api.uploadImage(jpeg);
        await kv.set(key, mediaId, { ex: KEEP_UPLOADED_SEC });
        return mediaId;
      } catch (e) {
        await kv.set(failedKey, 1, { ex: RETRY_UPLOAD_SEC });
        throw e;
      }
    } catch (e) {
      console.warn('[WechatMp] upload image failed', e instanceof Error ? e.message : e);
      return null;
    }
  }

  /** 微信有没有开放菜单接口给这个公众号 */
  private canUseMenu(): Promise<boolean> {
    return this.api.get('menu/get').then(
      () => true,
      (e) => {
        if (!(e instanceof WechatMpError)) throw e;
        if (e.code === NO_PERMISSION) return false;
        if (e.code === NO_MENU) return true;
        throw e;
      },
    );
  }

  /** 只有确定有客服消息权限时才显示，不为一个提示去试没有权限的接口 */
  startTyping(event: BotEvent): () => void {
    const openId = event.type === 'message' ? event.sender.userId : undefined;
    if (!openId) return () => undefined;
    // 只是个提示，没显示出来不要紧。微信不允许重复下发，一次能显示约 15 秒，回复送到就会消失
    void (async () => {
      if ((await canSendLater(this.id)) !== 'yes') return;
      await this.api.post('message/custom/typing', { touser: openId, command: 'Typing' });
    })().catch(() => undefined);
    return () => undefined;
  }

  /** 微信有没有开放客服消息。用一个不存在的人去试，不会打扰任何人；看不出来时返回 null */
  private async canUseCustomMessage(): Promise<boolean | null> {
    try {
      await this.api.post('message/custom/typing', { touser: 'nobody', command: 'Typing' });
      return true;
    } catch (e) {
      if (!(e instanceof WechatMpError)) throw e;
      if (e.code === NO_PERMISSION || e.code === WRONG_ACCOUNT_TYPE) return false;
      return WRONG_PERSON.includes(e.code ?? 0) ? true : null;
    }
  }

  async checkAbilities(): Promise<WechatMpAbilities> {
    try {
      const [menu, push] = await Promise.all([this.canUseMenu(), this.canUseCustomMessage()]);
      return { menu, push };
    } catch (e) {
      return { menu: null, push: null, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** 正在用的菜单。查得到不等于能改：没有认证的公众号只能在公众平台里设置 */
  async readMenu(): Promise<ChatMenu> {
    try {
      const canEdit = await this.canUseMenu();
      const live = await this.api.get<{ is_menu_open?: number; selfmenu_info?: { button?: Parameters<typeof menuFromWechat>[0] } }>('get_current_selfmenu_info');
      // 停用的菜单也给能改的人看，免得发布时不知不觉盖掉
      const shown = live.is_menu_open || canEdit;
      return { items: shown ? menuFromWechat(live.selfmenu_info?.button ?? []) : [], canEdit };
    } catch (e) {
      if (e instanceof WechatMpError && e.code === NO_PERMISSION) return { items: [], canEdit: false };
      return { items: [], canEdit: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  async saveMenu(items: MenuItem[]): Promise<void> {
    try {
      if (items.length) await this.api.post('menu/create', menuToWechat(items));
      else await this.api.get('menu/delete');
    } catch (e) {
      // 通用的说明讲的是客服消息
      if (e instanceof WechatMpError && e.code === NO_PERMISSION) throw new Error('微信只允许认证过的公众号从这里改菜单（48001）');
      throw e;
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
      const content = [text, image ? imageLink(image) : '', buttonLinks(buttons)].filter(Boolean).join('\n');
      if (!content) {
        return { success: false, error: 'Empty or unsupported message (text only)' };
      }

      const inbound = wechatMpPassiveReplyStorage.getStore();
      const isSender = target.userId === inbound?.inboundFields.FromUserName;
      const onlyImage = Boolean(image && !text && !buttons.length);
      // 先传好再看还能不能随响应回复，传的时候可能已经超时了
      const ownImage = image && onlyImage && inbound?.open && isSender && !inbound.text ? await withTimeout(this.uploadReplyImage(image), PASSIVE_UPLOAD_MS) : null;
      if (inbound?.open && isSender) {
        // 一次响应只能带一条消息，多条回复合并成一条
        const merged = inbound.text ? `${inbound.text}\n${content}` : content;
        if (utf8Bytes(merged) <= MAX_PASSIVE_BYTES) {
          // 之后又加了别的内容就不能用卡片了，按文字发，里面有图片的链接
          const link = buttons.length === 1 ? buttons[0] : undefined;
          if (ownImage && !inbound.text) inbound.image = { text: merged, mediaId: ownImage };
          else if (image && (!buttons.length || link?.url) && !inbound.text && text.length <= MAX_CARD_TEXT && !/<a\s/i.test(text)) {
            const [title, ...rest] = text.split('\n');
            // 只有一个打开网页的按钮时，点卡片就打开它
            inbound.card = { text: merged, title: title || link?.text || '查看图片', description: [...rest, title && link ? `${link.text} ›` : ''].join('\n').trim(), image, url: link?.url ?? image };
          }
          inbound.text = merged;
          return { success: true };
        }
      }
      if (inbound && isSender && (await canSendLater(this.id)) === 'no' && inbound.open) {
        await this.keepForSender(inbound, content);
        return { success: true };
      }

      const link = image ? imageLink(image) : '';
      const words = [text, buttonLinks(buttons)].filter(Boolean).join('\n');
      // 知道发不了客服消息时不用传图片
      const mediaId = image && (await canSendLater(this.id)) !== 'no' ? await this.uploadReplyImage(image) : null;
      const parts = mediaId ? [link, ...(words ? splitText(words, MAX_TEXT_BYTES, utf8Bytes) : [])] : splitText(content, MAX_TEXT_BYTES, utf8Bytes);
      try {
        while (parts.length > 0) {
          const isImage = mediaId && !partial;
          await this.sendCustom(target.userId, isImage ? { msgtype: 'image', image: { media_id: mediaId } } : { msgtype: 'text', text: { content: parts[0] } });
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
    return { userId: this.api.appId, nickname: this.name };
  }
}
