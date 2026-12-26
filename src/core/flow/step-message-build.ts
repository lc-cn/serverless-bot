import type { Message } from '@/types';
import { MessageBuilder } from './message-builder';
import type { JobContext } from './types';
import { fillName } from '@/lib/bots/fill-name';
import { interpolate } from './step-template';

/** 构建消息：text / template / segments */
export function buildMessage(
  config: {
    messageType?: 'text' | 'template' | 'segments';
    content?: string;
    template?: string;
    text?: string;
    segments?: Array<{
      type: 'text' | 'image' | 'at' | 'reply';
      data: Record<string, string>;
    }>;
  },
  context: JobContext
): Message {
  const messageType = config.messageType || 'text';

  switch (messageType) {
    case 'template': {
      const templateStr = config.template || config.content || config.text || '';
      const interpolated = interpolate(templateStr, context);
      return MessageBuilder.parse(interpolated, context.variables);
    }

    case 'segments': {
      if (!config.segments || config.segments.length === 0) {
        return [{ type: 'text', data: { text: '' } }];
      }
      return config.segments.map((seg) => ({
        type: seg.type,
        data: Object.fromEntries(
          Object.entries(seg.data).map(([k, v]) => [k, interpolate(v, context)])
        ),
      })) as Message;
    }

    case 'text':
    default: {
      const text = config.content || config.text || config.template || '';
      // 先填名字再算变量：客人说的话里有 {名字} 时照原样
      const interpolated = interpolate(fillName(text, context.event?.sender?.nickname), context);
      return [{ type: 'text', data: { text: interpolated } }];
    }
  }
}
