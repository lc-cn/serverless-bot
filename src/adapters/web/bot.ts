import { Bot } from '@/core/bot';
import { readVisitorImage } from '@/lib/webchat/images';
import { saveWebReply } from '@/lib/webchat/messages';
import { startTyping, stopTyping } from '@/lib/webchat/typing';
import type { BotConfig, BotEvent, Group, GroupDetail, Message, SendResult, SendTarget, User, UserDetail } from '@/types';

/** 访客的窗口从聊天记录里取回复，所以发送就是写进聊天记录 */
export class WebBot extends Bot {
  constructor(config: BotConfig) {
    super(config.id, 'web', config.name, config.config, config.ownerId);
  }

  async sendMessage(target: SendTarget, message: Message): Promise<SendResult> {
    if (target.type === 'group' || !target.userId) return { success: false, error: '网页聊天没有群' };
    return saveWebReply(this.id, target.userId, message, 'bot');
  }

  startTyping(event: BotEvent): () => void {
    startTyping(this.id, event.sender.userId);
    return () => stopTyping(this.id, event.sender.userId);
  }

  async openImage(data: Record<string, unknown>): Promise<Response | null> {
    const image = await readVisitorImage(this.id, String(data.file ?? ''));
    if (!image) throw new Error('图片已经过期');
    return new Response(new Uint8Array(image), { headers: { 'Content-Type': 'image/jpeg' } });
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
    return { userId: this.id, nickname: this.name };
  }
}
