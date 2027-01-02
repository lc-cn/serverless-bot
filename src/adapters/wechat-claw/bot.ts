import { Bot } from '@/core/bot';
import { extrasOf } from '@/lib/bots/reply-extras';
import { errorForLog } from '@/lib/shared/log-privacy';
import { splitText } from '@/lib/shared/split-text';
import type { BotConfig, BotEvent, Group, GroupDetail, Message, SendResult, SendTarget, User, UserDetail } from '@/types';
import { openClawImage, sendText, sendTyping, typingTicket, type Credentials, type ImageRef } from './ilink';
import { readChatToken } from './state';

const MAX_TEXT = 4000;
/** 微信里的“正在输入”过几秒会自己消失 */
const TYPING_MS = 5_000;

export const loginOf = ({ config }: Pick<BotConfig, 'config'>): Credentials => ({ token: String(config.botToken ?? ''), baseUrl: String(config.baseUrl ?? '') });
/** 扫码的那个人在微信这边的编号，只和他说话 */
export const personIn = ({ config }: Pick<BotConfig, 'config'>): string => String(config.userId ?? '');

/** 没有按钮，写成能照着回的几个字 */
function textIn(message: Message): string {
  const text = message.map((s) => (s.type === 'text' ? String(s.data.text ?? '') : s.type === 'at' && s.data.name ? `@${s.data.name} ` : '')).join('').trim();
  const { image, buttons } = extrasOf(message);
  const says = buttons.filter((b) => !b.url).map((b) => b.text);
  const zh = /\p{Script=Han}/u.test(text + says.join());
  return [
    text,
    image && /^https?:/.test(image) ? image : '',
    ...buttons.filter((b) => b.url).map((b) => `${b.text}${zh ? '：' : ': '}${b.url}`),
    says.length ? (zh ? `\n可以回：${says.map((x) => `「${x}」`).join('')}` : `\nYou can reply: ${says.map((x) => `“${x}”`).join(' ')}`) : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export class WechatClawBot extends Bot {
  private readonly login: Credentials;

  constructor(config: BotConfig) {
    super(config.id, 'wechat_claw', config.name, config.config, config.ownerId);
    this.login = loginOf(config);
  }

  async sendMessage(target: SendTarget, message: Message): Promise<SendResult> {
    const to = personIn({ config: this.config });
    if (target.type === 'group' || !to || target.userId !== to) return { success: false, error: '微信助手只能和扫码的人说话' };
    const text = textIn(message);
    if (!text) return { success: false, error: '没有能发的内容' };
    const parts = splitText(text, MAX_TEXT);
    let messageId = '';
    let unsure = false;
    for (const [i, part] of parts.entries()) {
      try {
        const chat = await readChatToken(this.id, this.login);
        if (!chat) throw new Error('他还没在微信里说过话，发不了 (chat window closed)');
        messageId = await sendText(this.login, to, chat, part);
        unsure ||= !messageId;
      } catch (e) {
        console.warn('[WechatClaw] send failed', { botId: this.id, error: errorForLog(e) });
        return { success: false, error: String(e), ...(i ? { partial: { sent: parts.slice(0, i).join('\n'), unsent: parts.slice(i).join('\n') } } : {}) };
      }
    }
    // 后面几段照样发完，但不能当成送到了
    if (unsure) return { success: false, error: '微信说发了，但没给编号，不一定送到 (no message id)' };
    return { success: true, messageId };
  }

  startTyping(event: BotEvent): () => void {
    const to = event.sender.userId;
    let stopped = false;
    let ticket: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const show = async () => {
      ticket ??= await typingTicket(this.login, to, await readChatToken(this.id, this.login));
      if (!ticket || stopped) return;
      await sendTyping(this.login, to, ticket, true);
      if (stopped) return void sendTyping(this.login, to, ticket, false).catch(() => undefined);
      timer = setTimeout(() => void show().catch(() => undefined), TYPING_MS);
    };
    // 显示不出来不影响回话
    void show().catch(() => undefined);
    return () => {
      stopped = true;
      clearTimeout(timer);
      if (ticket) void sendTyping(this.login, to, ticket, false).catch(() => undefined);
    };
  }

  async openImage(data: Record<string, unknown>, signal: AbortSignal): Promise<Response | null> {
    const ref = data.claw as ImageRef | undefined;
    if (!ref) throw new Error('没有图片地址');
    return new Response(new Uint8Array(await openClawImage(ref, signal)));
  }

  async getUserList(): Promise<User[]> {
    return [];
  }

  async getUserDetail(): Promise<UserDetail | null> {
    return null;
  }

  async getGroupList(): Promise<Group[]> {
    return [];
  }

  async getGroupDetail(): Promise<GroupDetail | null> {
    return null;
  }

  async handleFriendRequest(): Promise<boolean> {
    return false;
  }

  async handleGroupRequest(): Promise<boolean> {
    return false;
  }

  async recallMessage(): Promise<boolean> {
    return false;
  }

  async getLoginInfo(): Promise<{ userId: string; nickname: string }> {
    return { userId: String(this.config.botId ?? this.id), nickname: this.name };
  }
}
