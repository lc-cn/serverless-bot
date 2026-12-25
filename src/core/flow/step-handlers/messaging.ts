import { howToAnswer, rememberNotice } from '@/lib/chat/answer-from-app';
import { messageTextFromMessageEvent, resolveChatMemoryPeer } from '@/lib/chat/chat-memory-peer';
import type { FlowAction, Message, MessageEvent } from '@/types';
import type { JobContext } from '../types';
import { buildMessage } from '../step-message-build';
import { interpolate } from '../step-template';
import { cleanExtras, type ReplyExtras } from '@/lib/bots/reply-extras';
import { addExtras } from '@/lib/bots/reply-images';

/** 到点自动发的内容都是主人写的，里面的 @everyone 有效；别的可能带着客人说的话，不能让他借机器人提醒所有人 */
function byOwner(message: Message, { event }: JobContext): Message {
  const timed = event.sender?.userId === 'scheduled_task';
  return timed ? message.map((seg) => (seg.type === 'text' ? { ...seg, data: { ...seg.data, mentionAll: true } } : seg)) : message;
}

/** 步骤里另外填的图片和按钮 */
const extrasIn = (config: ReplyExtras): ReplyExtras => cleanExtras({ image: config.image, buttons: config.buttons }) ?? {};

export async function executeSendMessage(
  action: FlowAction,
  context: JobContext
): Promise<unknown> {
  const config = action.config as {
    messageType?: 'text' | 'template' | 'segments';
    content?: string;
    text?: string;
    template?: string;
    segments?: Array<{
      type: 'text' | 'image' | 'at' | 'reply';
      data: Record<string, string>;
    }>;
    target?: {
      type: 'private' | 'group';
      id: string;
    };
    replyToEvent?: boolean;
    /** 发给主人的提醒，说的是这条消息的发送人 */
    aboutSender?: boolean;
  } & ReplyExtras;

  const message = byOwner(addExtras(buildMessage(config, context), extrasIn(config)), context);
  const peer = config.aboutSender && context.event.platform !== 'sandbox' ? resolveChatMemoryPeer(context.event) : null;
  if (peer && config.target) {
    const said = messageTextFromMessageEvent(context.event as MessageEvent);
    message.push({ type: 'text', data: { text: await howToAnswer(context.bot, config.target.type, peer, said) } });
  }

  let sendResult;
  if (config.target) {
    const targetId = interpolate(config.target.id, context);
    const target =
      config.target.type === 'group'
        ? { type: 'group' as const, groupId: targetId }
        : { type: 'private' as const, userId: targetId };
    sendResult = await context.bot.sendMessage(target, message);
    if (peer) await rememberNotice(context.bot, target, sendResult, { peerType: peer.peerType, peerId: peer.peerId, name: context.event.sender?.nickname || peer.peerId });
  } else {
    sendResult = await context.bot.reply(context.event, message);
  }

  if (!sendResult.success) {
    throw new Error(sendResult.error || 'send_message failed');
  }

  return {
    type: 'send_message',
    message,
    sendResult,
  };
}

export async function executeHardcode(
  action: FlowAction,
  context: JobContext
): Promise<unknown> {
  const config = action.config as {
    messageType?: 'text' | 'template' | 'segments';
    content?: string;
    text?: string;
    template?: string;
    segments?: Array<{
      type: 'text' | 'image' | 'at' | 'reply';
      data: Record<string, string>;
    }>;
  };

  const message = buildMessage(config, context);

  const sendResult = await context.bot.reply(context.event, message);
  if (!sendResult.success) {
    throw new Error(sendResult.error || 'hardcode reply failed');
  }

  return { type: 'hardcode', message, sendResult };
}

export async function executeRandomReply(
  action: FlowAction,
  context: JobContext
): Promise<unknown> {
  const config = action.config as {
    replies: Array<{
      content?: string;
      text?: string;
      template?: string;
      messageType?: 'text' | 'template';
    } | string>;
    messageType?: 'text' | 'template';
    saveAs?: string;
  } & ReplyExtras;

  if (!config.replies || config.replies.length === 0) {
    throw new Error('No replies configured');
  }

  const randomReplyConfig = config.replies[Math.floor(Math.random() * config.replies.length)];

  const replyConfig =
    typeof randomReplyConfig === 'string'
      ? { content: randomReplyConfig, messageType: config.messageType || 'text' }
      : {
          ...randomReplyConfig,
          messageType: randomReplyConfig.messageType || config.messageType || 'text',
        };

  if (config.saveAs) {
    const content = replyConfig.content || replyConfig.text || replyConfig.template || '';
    context.variables[config.saveAs] = content;
    return { type: 'random_reply_save', saved: config.saveAs };
  }

  const message = byOwner(addExtras(buildMessage(replyConfig, context), extrasIn(config)), context);
  const sendResult = await context.bot.reply(context.event, message);
  if (!sendResult.success) {
    throw new Error(sendResult.error || 'random_reply send failed');
  }
  return { type: 'random_reply', message, sendResult };
}

export async function executeTemplateMessage(
  action: FlowAction,
  context: JobContext
): Promise<unknown> {
  const config = action.config as {
    messageType?: 'text' | 'template' | 'segments';
    content?: string;
    text?: string;
    template?: string;
    segments?: Array<{
      type: 'text' | 'image' | 'at' | 'reply';
      data: Record<string, string>;
    }>;
    format?: 'plain' | 'markdown';
    saveAs?: string;
  };

  if (config.saveAs) {
    const content = config.template || config.content || config.text || '';
    const interpolated = interpolate(content, context);
    context.variables[config.saveAs] = interpolated;
    return { type: 'template_message_save', saved: config.saveAs };
  }

  const message = buildMessage(config, context);
  const sendResult = await context.bot.reply(context.event, message);
  if (!sendResult.success) {
    throw new Error(sendResult.error || 'template_message send failed');
  }
  return { type: 'template_message', message, sendResult };
}

export async function executeForwardMessage(
  action: FlowAction,
  context: JobContext
): Promise<unknown> {
  const config = action.config as {
    targetType: 'private' | 'group';
    targetId: string;
    messageId?: string;
  };

  if (context.event.type !== 'message') {
    throw new Error('Can only forward message events');
  }

  const msgEvent = context.event as MessageEvent;
  const targetId = interpolate(config.targetId, context);

  const sendResult = await context.bot.sendMessage(
    config.targetType === 'group'
      ? { type: 'group', groupId: targetId }
      : { type: 'private', userId: targetId },
    msgEvent.content
  );

  if (!sendResult.success) {
    throw new Error(sendResult.error || 'forward_message failed');
  }

  return { type: 'forward_message', sendResult };
}
