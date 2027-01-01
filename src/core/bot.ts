import {
  Message,
  SendResult,
  SendTarget,
  User,
  UserDetail,
  Group,
  GroupDetail,
  BotEvent,
  MessageEvent,
  ActionResult,
  GroupAccess,
  MemberRole,
} from '@/types';
import type { ChatMenu, MenuItem } from '@/lib/bots/chat-menu';

/**
 * Bot 抽象基类
 * 所有平台的 Bot 实现都必须继承此类并实现所有抽象方法
 */
export abstract class Bot {
  /** Bot ID */
  public readonly id: string;
  
  /** 所属平台 */
  public readonly platform: string;
  
  /** Bot 名称 */
  public readonly name: string;

  /** 创建者用户 ID（用于解析 LLM Agent 等租户资源） */
  public readonly ownerId?: string;
  
  /** Bot 配置 */
  protected config: Record<string, unknown>;

  constructor(
    id: string,
    platform: string,
    name: string,
    config: Record<string, unknown>,
    ownerId?: string
  ) {
    this.id = id;
    this.platform = platform;
    this.name = name;
    this.config = config;
    this.ownerId = ownerId;
  }

  // ==================== 消息发送 ====================

  /**
   * 统一的消息发送方法
   * @param target 发送目标（私聊/群聊）
   * @param message 消息内容（消息段数组）
   * @returns 发送结果
   */
  abstract sendMessage(target: SendTarget, message: Message): Promise<SendResult>;

  /**
   * 发送私聊消息的便捷方法
   */
  async sendPrivateMessage(userId: string, message: Message): Promise<SendResult> {
    return this.sendMessage({ type: 'private', userId }, message);
  }

  /**
   * 发送群消息的便捷方法
   */
  async sendGroupMessage(groupId: string, message: Message): Promise<SendResult> {
    return this.sendMessage({ type: 'group', groupId }, message);
  }

  /**
   * 发送纯文本消息的便捷方法
   */
  async sendText(target: SendTarget, text: string): Promise<SendResult> {
    return this.sendMessage(target, [{ type: 'text', data: { text } }]);
  }

  // ==================== 用户相关 ====================

  /**
   * 获取用户列表
   * @param groupId 群组ID（可选，如果提供则获取群成员列表）
   * @returns 用户列表
   */
  abstract getUserList(groupId?: string): Promise<User[]>;

  /**
   * 获取用户详情
   * @param userId 用户ID
   * @param groupId 群组ID（可选，用于获取群内用户信息）
   * @returns 用户详情
   */
  abstract getUserDetail(userId: string, groupId?: string): Promise<UserDetail | null>;

  // ==================== 群组相关 ====================

  /**
   * 获取群组列表
   * @returns 群组列表
   */
  abstract getGroupList(): Promise<Group[]>;

  /**
   * 获取群组详情
   * @param groupId 群组ID
   * @returns 群组详情
   */
  abstract getGroupDetail(groupId: string): Promise<GroupDetail | null>;

  // ==================== 请求处理 ====================

  /**
   * 处理好友请求
   * @param flag 请求标识
   * @param approve 是否同意
   * @param remark 备注（可选）
   */
  abstract handleFriendRequest(
    flag: string,
    approve: boolean,
    remark?: string
  ): Promise<boolean>;

  /**
   * 处理群组邀请/加群请求
   * @param flag 请求标识
   * @param approve 是否同意
   * @param reason 拒绝理由（可选）
   */
  abstract handleGroupRequest(
    flag: string,
    approve: boolean,
    reason?: string
  ): Promise<boolean>;

  // ==================== 其他操作 ====================

  /**
   * 撤回消息
   * @param messageId 消息ID
   * @param event 这条消息来自哪个事件，有的平台要知道在哪个群
   */
  abstract recallMessage(messageId: string, event?: BotEvent): Promise<boolean>;

  /** 把收到的消息转给别人；平台能原样转发时重写它 */
  async forward(target: SendTarget, event: MessageEvent): Promise<SendResult> {
    // 引用的是原来那个聊天里的消息，发到别处没有意义
    return this.sendMessage(target, event.content.filter((seg) => seg.type !== 'reply' && !seg.data.quoted));
  }

  /** 在群里禁言一个人多少秒，0 是解除；办不到返回 false */
  async muteMember(_groupId: string, _userId: string, _seconds: number): Promise<boolean> {
    return false;
  }

  /** 把一个人移出群；办不到返回 false */
  async removeMember(_groupId: string, _userId: string): Promise<boolean> {
    return false;
  }

  // ==================== 管理群 ====================
  // 和上面三个做的是同样的事，另外说明没办成的原因。groupId 在 Discord 上填频道或服务器都可以

  async tryRecall(_groupId: string, _messageId: string): Promise<ActionResult> {
    return { ok: false, reason: 'unsupported' };
  }

  async tryMute(_groupId: string, _userId: string, _seconds: number): Promise<ActionResult> {
    return { ok: false, reason: 'unsupported' };
  }

  async tryRemove(_groupId: string, _userId: string): Promise<ActionResult> {
    return { ok: false, reason: 'unsupported' };
  }

  /** 是不是群成员自己打字发出来的；点按钮、命令、频道自动转来的不算，不检查违规 */
  isMemberSpeech(_event: BotEvent): boolean {
    return false;
  }

  /** 说话的人在群里的身份。查不到时是 unknown，不能当成普通成员处罚 */
  async memberRole(_event: BotEvent): Promise<MemberRole> {
    return 'unknown';
  }

  /** 机器人在这个群里有哪些权限，每次都现查。Discord 填服务器编号 */
  async checkAccess(_communityId: string): Promise<GroupAccess> {
    return { state: 'unknown', can: {} };
  }

  /** 机器人现在在哪些群里；平台不告诉时返回 null */
  async listCommunityIds(): Promise<string[] | null> {
    return null;
  }

  /**
   * 获取登录信息
   */
  abstract getLoginInfo(): Promise<{ userId: string; nickname: string }>;

  // ==================== 事件回复 ====================

  /** 群消息是不是冲着机器人来的（@ 它或回复它）。只推送 @ 消息的平台不用重写 */
  async isAddressed(_event: BotEvent): Promise<boolean> {
    return true;
  }

  /** 对方是不是刚打开聊天，这时发送欢迎语 */
  isGreeting(event: BotEvent): boolean {
    return (
      event.type === 'message' && event.subType === 'private' && /^\/start(\s|@|$)/.test((event as MessageEvent).rawContent)
    );
  }

  /** 读取聊天窗口底部的菜单；只有 menuRulesFor 里登记过的平台才有 */
  readMenu?(): Promise<ChatMenu>;

  /** 换成这份菜单，空的表示删掉；平台不接受时抛出错误 */
  saveMenu?(items: MenuItem[]): Promise<void>;

  /** 事件里没带名字、头像或群名的平台，在记下会话和运行流程之前补上（直接写进 event） */
  async completeEvent(_event: BotEvent): Promise<void> {}

  /** 收到事件、运行流程之前调用，供平台记下之后主动发消息时要用的信息 */
  async noteIncoming(_event: BotEvent): Promise<void> {}

  /** 一条事件的所有流程都运行完后调用，供平台收尾（如结束“正在思考”的提示） */
  async finishEvent(_event: BotEvent): Promise<void> {}

  /** AI 想答案的时候，让对方看到“正在输入”。返回的函数用来停下 */
  startTyping(_event: BotEvent): () => void {
    return () => undefined;
  }

  /** 取收到的图片，data 是图片消息段的内容。返回 null 时直接用里面的 url */
  async openImage(_data: Record<string, unknown>, _signal: AbortSignal): Promise<Response | null> {
    return null;
  }

  /** 消息里没有带头像时，向平台取人或群的头像；取不到返回 null */
  async openAvatar(_peerId: string, _signal: AbortSignal): Promise<Response | null> {
    return null;
  }

  /**
   * 快速回复事件
   * @param event 原始事件
   * @param message 回复消息
   */
  async reply(event: BotEvent, message: Message): Promise<SendResult> {
    // 群里的通知（例如新人进群）没有可以回复的消息，直接发到群里
    const groupId = event.type === 'request' ? undefined : event.groupId;
    if (groupId && (event.type === 'notice' || event.subType === 'group')) {
      return this.sendMessage({ type: 'group', groupId }, message);
    }
    if (event.type !== 'message') {
      return {
        success: false,
        error: '只有收到消息时才能直接回复；定时任务和通知请改用「发送消息」步骤并填写接收人',
      };
    }
    return this.sendMessage({ type: 'private', userId: event.sender.userId }, message);
  }

  /**
   * 快速回复文本
   */
  async replyText(event: BotEvent, text: string): Promise<SendResult> {
    return this.reply(event, [{ type: 'text', data: { text } }]);
  }
}

/**
 * Bot 工厂方法类型
 */
export type BotFactory = (
  id: string,
  config: Record<string, unknown>
) => Bot;
