/** LINE 推送过来的内容，只列用到的字段。参考 https://developers.line.biz/en/reference/messaging-api/#webhook-event-objects */

type Mentionee = { index: number; length: number; type: 'user' | 'all'; userId?: string; isSelf?: boolean };

export type LineMessage = {
  id: string;
  type: string;
  text?: string;
  mention?: { mentionees: Mentionee[] };
  quotedMessageId?: string;
  contentProvider?: { type: 'line' | 'external'; originalContentUrl?: string };
  duration?: number;
  fileName?: string;
  title?: string;
  address?: string;
  latitude?: number;
  longitude?: number;
  packageId?: string;
  stickerId?: string;
  keywords?: string[];
};

export type LineSource = { type: 'user' | 'group' | 'room'; userId?: string; groupId?: string; roomId?: string };

export type LineEvent = {
  type: string;
  mode?: 'active' | 'standby';
  timestamp: number;
  source?: LineSource;
  webhookEventId: string;
  replyToken?: string;
  message?: LineMessage;
  postback?: { data: string };
  joined?: { members: LineSource[] };
  left?: { members: LineSource[] };
};
