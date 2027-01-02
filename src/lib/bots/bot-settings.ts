import { announce } from '@/lib/chat/live';
import { z } from 'zod';
import { askingKey } from '@/lib/customers/asking-key';
import { db, getKvRedis } from '@/lib/data-layer';
import { ReplyExtrasSchema } from './reply-extras';
import { WebChatSchema } from '@/lib/webchat/look';
import { hookKind } from './hook-notice';
import type { PeerType } from '@/lib/persistence/chat-store';

export const DEFAULT_TIMEZONE = 'Asia/Shanghai';

const TimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/** 聊天记录可以选的保留天数；0 表示一直保留 */
export const KEEP_DAYS = [0, 30, 90, 180, 365] as const;

/** 机器人拿来做什么，只决定先显示什么，不关任何功能 */
/** notices 只用来发自动消息；self 是给主人自己用的助手，要连上账号才开始 */
export const BOT_USES = ['answer', 'groups', 'notices', 'self'] as const;
export type BotUse = (typeof BOT_USES)[number];
const isUse = (x: unknown): x is BotUse => BOT_USES.includes(x as BotUse);

export const BotSettingsSchema = z.object({
  /** 对方第一次打开聊天或关注公众号时发送；空表示不发 */
  welcome: z.string().trim().max(2000).default(''),
  /** 欢迎语带的图片和按钮 */
  welcomeExtras: ReplyExtrasSchema.default({}),
  /** 每日次数按这个时区的零点重新计算，人工回复的时间也按它算 */
  timezone: z.string().max(64).default(DEFAULT_TIMEZONE),
  /** 自动回复出错时发给对方；空表示不发 */
  failureReply: z.string().trim().max(500).default(''),
  /** 每个人每天最多问几次 AI；0 表示不限 */
  aiDailyLimit: z.number().int().min(0).max(10_000).default(0),
  /** 次数用完时发给对方；空表示不发 */
  aiLimitReply: z.string().trim().max(500).default(''),
  /** 群里没有 @ 机器人、也不是回复它的消息，只处理说到了关键词的，不插话 */
  groupMentionOnly: z.boolean().default(false),
  /** 自动回复出错时发邮件给机器人的主人 */
  alertEmail: z.boolean().default(true),
  /** 什么时候有人工回复；这以外需要人来回的，先发 reply 告诉对方。null 表示不分时间 */
  hours: z.object({ from: TimeSchema, to: TimeSchema, days: z.array(z.number().int().min(0).max(6)).max(7), reply: z.string().trim().max(500) }).nullable().default(null),
  /** 有人等着回、自动回复出错时，用这个机器人告诉谁 */
  notifyTo: z.object({ type: z.enum(['private', 'group']), id: z.string().trim().min(1).max(200), name: z.string().max(200) }).nullable().default(null),
  /** 没选上面那个时，用主人连过助手的账号，或他另一个机器人告诉他；选了“不用发”就是 false */
  notifyAuto: z.boolean().default(true),
  /** 同时发到主人的个人微信（Server酱），或飞书、企业微信、钉钉的群机器人 */
  notifyUrl: z.string().trim().max(500).refine((x) => !x || hookKind(x) !== null).default(''),
  /** 多久把来了多少人、答得怎么样发到上面两个地方一次 */
  digest: z.enum(['off', 'daily', 'weekly']).default('off'),
  /** 聊天记录保留多少天，过期自动删除；0 表示一直保留 */
  keepDays: z.literal(KEEP_DAYS).default(0),
  /** 主人暂停了自动回复：消息照样收下，只是不回 */
  paused: z.boolean().default(false),
  /** Telegram：谁把机器人接到了自己的个人账号；allowed 由主人在设置里点，没点的不处理 */
  personalAccounts: z
    .array(z.object({ id: z.string(), name: z.string(), link: z.string(), canReply: z.boolean(), connected: z.boolean(), allowed: z.boolean() }))
    .default([]),
  /** 一句话符合好几条回复时先用哪条，按流程的编号排；空表示没排过 */
  replyOrder: z.array(z.string()).default([]),
  /** 还参考哪些机器人的资料，都是同一个主人的；那边改了，这边跟着变 */
  sharedDocs: z.array(z.string().max(100)).max(20).default([]),
  /** 空的是以前的机器人，没问过。认不出的去掉，不能因此把别的设置也当成坏的 */
  uses: z.preprocess((x) => (Array.isArray(x) ? [...new Set(x.filter(isUse))] : []), z.array(z.enum(BOT_USES))).default([]),
  /** 网页聊天窗口的外观和窗口里写的信息 */
  webChat: WebChatSchema.prefault({}),
});

export type BotSettings = z.infer<typeof BotSettingsSchema>;

export const DEFAULT_BOT_SETTINGS: BotSettings = BotSettingsSchema.parse({});

const readRow = (botId: string) =>
  db.queryOne<{ settings_json: string }>('SELECT settings_json FROM bot_settings WHERE bot_id = ?', [botId]);

export const parseRow = (row: { settings_json: string } | null | undefined): BotSettings => {
  if (!row) return DEFAULT_BOT_SETTINGS;
  const parsed = BotSettingsSchema.safeParse(JSON.parse(row.settings_json));
  return parsed.success ? parsed.data : DEFAULT_BOT_SETTINGS;
};

export async function getBotSettings(botId: string): Promise<BotSettings> {
  return parseRow(await readRow(botId));
}

export async function hasBotSettings(botId: string): Promise<boolean> {
  return Boolean(await db.queryOne('SELECT bot_id FROM bot_settings WHERE bot_id = ?', [botId]));
}

export async function saveBotSettings(botId: string, settings: BotSettings): Promise<void> {
  await db.execute('REPLACE INTO bot_settings (bot_id, settings_json, updated_at) VALUES (?, ?, ?)', [
    botId,
    JSON.stringify(settings),
    Date.now(),
  ]);
}

/**
 * 在现有设置上改。读和写之间被别的请求改过时，按新的内容重来，不会把别人刚改的盖回去
 * （比如刚改成一直保留，又被写回 30 天，记录就被删了）。change 返回 null 表示不改，结果也是 null。
 */
export async function updateBotSettings(
  botId: string,
  change: (old: BotSettings) => BotSettings | null,
): Promise<{ old: BotSettings; settings: BotSettings } | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await readRow(botId);
    const old = parseRow(row);
    const settings = change(old);
    if (!settings) return null;
    const json = JSON.stringify(settings);
    if (row?.settings_json === json) return { old, settings };
    if (row) {
      const done = await db.execute(
        'UPDATE bot_settings SET settings_json = ?, updated_at = ? WHERE bot_id = ? AND settings_json = ?',
        [json, Date.now(), botId, row.settings_json],
      );
      if (done.changes > 0) return { old, settings };
    } else {
      try {
        await db.execute('INSERT INTO bot_settings (bot_id, settings_json, updated_at) VALUES (?, ?, ?)', [botId, json, Date.now()]);
        return { old, settings };
      } catch (e) {
        // 别的请求刚好先存了一份：按那一份重来
        if (!(await readRow(botId))) throw e;
      }
    }
  }
  throw new Error('bot settings are being changed by other requests');
}

export async function setBotPaused(botId: string, paused: boolean): Promise<void> {
  await updateBotSettings(botId, (old) => ({ ...old, paused }));
}

/** 还没执行数据库迁移时没有这张表，按没有暂停处理 */
export const isBotPaused = (botId: string): Promise<boolean> =>
  getBotSettings(botId).then(
    (s) => s.paused,
    () => false,
  );

export type ChatPeer = { peerType: PeerType; peerId: string };

/** 一直暂停，直到手动恢复 */
export const PAUSE_FOREVER = 253402300799000;
/** 在控制台手动回复后，自动回复暂停多久 */
export const PAUSE_AFTER_MANUAL_REPLY_MS = 60 * 60 * 1000;
/** 对方要找真人时，自动回复最多等这么久；主人一直没来，机器人再接着回 */
export const PAUSE_FOR_HUMAN_MS = 24 * 60 * 60 * 1000;

/** 自动回复恢复的时间（毫秒）；没有暂停时返回 null */
export async function getChatPausedUntil(botId: string, peer: ChatPeer): Promise<number | null> {
  const row = await db.queryOne<{ resume_at: number }>(
    'SELECT resume_at FROM paused_chats WHERE bot_id = ? AND peer_type = ? AND peer_id = ?',
    [botId, peer.peerType, peer.peerId],
  );
  const until = Number(row?.resume_at ?? 0);
  return until > Date.now() ? until : null;
}

export async function pauseChat(botId: string, peer: ChatPeer, until: number): Promise<void> {
  await db.execute('REPLACE INTO paused_chats (bot_id, peer_type, peer_id, resume_at) VALUES (?, ?, ?, ?)', [
    botId,
    peer.peerType,
    peer.peerId,
    until,
  ]);
  announce(botId, peer);
  // 主人接手了，机器人不再等对方回答刚才问的资料
  if (peer.peerType === 'contact') await getKvRedis().del(askingKey(botId, peer.peerId)).catch((e) => console.warn('[ask] forget failed', e));
}

export async function resumeChat(botId: string, peer: ChatPeer): Promise<void> {
  await db.execute('DELETE FROM paused_chats WHERE bot_id = ? AND peer_type = ? AND peer_id = ?', [
    botId,
    peer.peerType,
    peer.peerId,
  ]);
  announce(botId, peer);
}

/** 正由主人接手的会话 */
export async function listChatPauses(botId: string): Promise<(ChatPeer & { until: number })[]> {
  const rows = await db.query<{ peer_type: PeerType; peer_id: string; resume_at: number }>(
    'SELECT peer_type, peer_id, resume_at FROM paused_chats WHERE bot_id = ? AND resume_at > ?',
    [botId, Date.now()],
  );
  return rows.map((r) => ({ peerType: r.peer_type, peerId: r.peer_id, until: Number(r.resume_at) }));
}
