import { howToAnswer, noticeButtons, rememberNotice } from '@/lib/chat/answer-from-app';
import { messageTextFromMessageEvent, resolveChatMemoryPeer } from '@/lib/chat/chat-memory-peer';
import type { FlowAction, Message, MessageEvent, SendResult } from '@/types';
import type { JobContext } from '../types';
import { buildMessage } from '../step-message-build';
import { takeFlowRequest } from '../flow-rate';
import { interpolate } from '../step-template';
import { cleanExtras, type ReplyExtras } from '@/lib/bots/reply-extras';
import { addExtras } from '@/lib/bots/reply-images';
import { sendToHook } from '@/lib/bots/owner-notice';
import { plainText } from '@/lib/chat/message-text';
import { openAddress, targetsOf, type Target } from '@/lib/notices/targets';

type Content = Parameters<typeof buildMessage>[0];
const everyoneIn = (message: Message) => message.reduce((n, seg) => n + (seg.type === 'text' ? (String(seg.data.text).match(/@(everyone|here)/g)?.length ?? 0) : 0), 0);

/**
 * 定时发送时，主人在步骤里亲手写的 @everyone 有效。
 * 填进来的内容（AI 的回答、接口的结果）可能带着客人说的话，里面多出 @everyone 时谁都不提醒。
 */
function byOwner(message: Message, config: Content, context: JobContext): Message {
  if (context.event.sender?.userId !== 'scheduled_task') return message;
  const written = JSON.parse(JSON.stringify(config, (_, v) => (typeof v === 'string' ? v.replace(/\$\{[^}]*\}/g, ' ') : v))) as Content;
  const count = everyoneIn(buildMessage(written, context));
  if (!count || count !== everyoneIn(message)) return message;
  return message.map((seg) => (seg.type === 'text' ? { ...seg, data: { ...seg.data, mentionAll: true } } : seg));
}

function sendTo({ bot }: JobContext, target: Target, message: Message): Promise<SendResult> {
  // 试运行时只看会发什么，不真的发到群里
  if (target.type === 'hook' && bot.platform === 'sandbox') return bot.sendMessage({ type: 'group', groupId: target.name || target.id }, message);
  if (target.type === 'hook') return sendToHook(bot, openAddress(target), plainText(message));
  return bot.sendMessage(target.type === 'group' ? { type: 'group', groupId: target.id } : { type: 'private', userId: target.id }, message);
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
    /** 定时消息可以发给几个群或人，target 是其中第一个 */
    targets?: unknown;
    replyToEvent?: boolean;
    /** 发给主人的提醒，说的是这条消息的发送人 */
    aboutSender?: boolean;
    /** 是在叫主人来，要记到“等你回复”里 */
    calls?: boolean;
    /** 说的是“晚点回你”，要记到“等你回复”里 */
    later?: boolean;
  } & ReplyExtras;

  const message = byOwner(addExtras(buildMessage(config, context), extrasIn(config)), config, context);
  const peer = config.aboutSender && context.event.platform !== 'sandbox' ? resolveChatMemoryPeer(context.event) : null;
  if (peer && config.target) {
    const said = messageTextFromMessageEvent(context.event as MessageEvent);
    // 主人在步骤里自己加了按钮的，不再加
    const to = { type: config.target.type, [config.target.type === 'group' ? 'groupId' : 'userId']: interpolate(config.target.id, context) };
    const buttons = message.some((x) => x.type === 'buttons') ? [] : await noticeButtons(context.bot, to, { ...peer, name: context.event.sender?.nickname || peer.peerId, said });
    message.push({ type: 'text', data: { text: await howToAnswer(context.bot, config.target.type, peer, said, { buttons: buttons.length > 0 }) } }, ...buttons);
  }

  let sendResult;
  const targets = targetsOf(config);
  if (targets.length > 1 || targets[0]?.type === 'hook') {
    // 一个没发成不耽误别的，最后再说哪几个没成
    const failed: string[] = [];
    for (const [i, target] of targets.entries()) {
      // 执行这一步时只算了一次，多发的每一个也要算
      const result = await (i ? takeFlowRequest('bot', context) : Promise.resolve()).then(() => sendTo(context, target, message)).catch((e) => ({ success: false, error: String(e) }));
      if (result.success) sendResult ??= result;
      else failed.push(`${target.name || target.id}: ${result.error || 'send failed'}`);
    }
    if (failed.length) throw new Error(failed.join('\n'));
    sendResult ??= { success: true };
  } else if (config.target) {
    const targetId = interpolate(config.target.id, context);
    const target =
      config.target.type === 'group'
        ? { type: 'group' as const, groupId: targetId }
        : { type: 'private' as const, userId: targetId };
    sendResult = await context.bot.sendMessage(target, message);
    if (peer) await rememberNotice(context.bot, target, sendResult, { peerType: peer.peerType, peerId: peer.peerId, name: context.event.sender?.nickname || peer.peerId, said: messageTextFromMessageEvent(context.event as MessageEvent) });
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
    ...(config.calls ? { needs: 'human' } : config.later ? { needs: 'left' } : {}),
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
    later?: boolean;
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

  const message = byOwner(addExtras(buildMessage(replyConfig, context), extrasIn(config)), replyConfig, context);
  const sendResult = await context.bot.reply(context.event, message);
  if (!sendResult.success) {
    throw new Error(sendResult.error || 'random_reply send failed');
  }
  return { type: 'random_reply', message, sendResult, ...(config.later ? { needs: 'left' } : {}) };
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

  const sendResult = await context.bot.forward(
    config.targetType === 'group'
      ? { type: 'group', groupId: targetId }
      : { type: 'private', userId: targetId },
    msgEvent
  );

  if (!sendResult.success) {
    throw new Error(sendResult.error || 'forward_message failed');
  }

  return { type: 'forward_message', sendResult };
}
