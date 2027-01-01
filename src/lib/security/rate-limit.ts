import { createHash } from 'node:crypto';
import { getPaidRateLimits } from '@/lib/billing/plan';
import { trustedClientIp } from '@/lib/http/client-ip';
import { getKvRedis } from '@/lib/kv/kv-runtime';
import { getPlatformSettings } from '@/lib/platform-settings';

interface Bucket {
  name: string;
  /** 限流对象，如账号或 IP；为空时跳过 */
  subject: string | null;
  limit: number;
  windowSec: number;
}

/** 键里只放摘要，不把账号和 IP 明文写进 Redis */
function bucketKey({ name, subject, windowSec }: Bucket): string {
  const digest = createHash('sha256').update(subject ?? '').digest('base64url').slice(0, 24);
  return `rate:${name}:${digest}:${Math.floor(Date.now() / 1000 / windowSec)}`;
}

/** 先计数再判断，并发请求也不会超过上限。Redis 出错时放行，避免所有人都无法使用 */
async function hit(buckets: Bucket[]): Promise<boolean> {
  try {
    const kv = getKvRedis();
    const active = buckets.filter((b) => b.subject);
    const counts = await Promise.all(active.map((b) => kv.incr(bucketKey(b), b.windowSec)));
    return counts.every((count, i) => count <= active[i].limit);
  } catch (error) {
    console.error('[rate-limit] 计数失败，本次放行', error);
    return true;
  }
}

const QUARTER = 15 * 60;

/** 密码登录。同一账号的总上限较高，避免别人故意输错就把账号锁住 */
export async function allowPasswordLogin(headers: Headers, identifier: string): Promise<boolean> {
  const ip = trustedClientIp(headers);
  const account = identifier.trim().toLowerCase();
  return hit([
    { name: 'login', subject: `${account}\n${ip ?? ''}`, limit: 10, windowSec: QUARTER },
    { name: 'login-account', subject: account, limit: 100, windowSec: QUARTER },
    { name: 'login-ip', subject: ip, limit: 60, windowSec: QUARTER },
  ]);
}

export async function allowRegistration(headers: Headers): Promise<boolean> {
  const ip = trustedClientIp(headers);
  return hit([
    { name: 'register-ip', subject: ip, limit: 10, windowSec: 3600 },
    { name: 'register', subject: 'all', limit: 200, windowSec: 3600 },
  ]);
}

/** 从网页导入资料 */
export async function allowPageImport(userId: string): Promise<boolean> {
  return hit([{ name: 'page-import', subject: userId, limit: 20, windowSec: 60 }]);
}

/** 自动消息里填网址时看一下网站 */
export const allowFeedLook = (userId: string): Promise<boolean> => hit([{ name: 'feed-look', subject: userId, limit: 10, windowSec: 60 }, { name: 'feed-look-day', subject: userId, limit: 200, windowSec: 86_400 }]);

/** 导出聊天记录要把整个机器人的记录读一遍 */
export async function allowChatExport(userId: string): Promise<boolean> {
  return hit([{ name: 'chat-export', subject: userId, limit: 5, windowSec: 60 }]);
}

/** 试发：只用来看看效果，用不着很多次 */
export const allowTestSend = (userId: string): Promise<boolean> => hit([{ name: 'test-send', subject: userId, limit: 10, windowSec: 60 }, { name: 'test-send-day', subject: userId, limit: 200, windowSec: 86_400 }]);

/** 下单。每次点购买都会新建一张订单 */
export async function allowCheckout(userId: string): Promise<boolean> {
  return hit([{ name: 'checkout', subject: userId, limit: 20, windowSec: QUARTER }]);
}

/** 上传回复里要带的图片 */
export async function allowImageUpload(userId: string): Promise<boolean> {
  return hit([{ name: 'image-upload', subject: userId, limit: 20, windowSec: 60 }]);
}

/** 网页聊天谁都能打开，按网络地址和机器人限制。超了自己那份的不再算进机器人的总数，免得一个人把别人都挡住 */
export const allowWebVisitor = async (headers: Headers, botId: string): Promise<boolean> =>
  (await hit([{ name: 'web-visitor-ip', subject: trustedClientIp(headers), limit: 60, windowSec: 3600 }])) &&
  hit([{ name: 'web-visitor', subject: botId, limit: 2000, windowSec: 3600 }]);

export const allowWebMessage = async (headers: Headers, botId: string, visitorId: string): Promise<boolean> =>
  (await hit([{ name: 'web-message', subject: `${botId}\n${visitorId}`, limit: 20, windowSec: 60 }])) &&
  (await hit([{ name: 'web-message-ip', subject: trustedClientIp(headers), limit: 60, windowSec: 60 }])) &&
  hit([{ name: 'web-message-bot', subject: botId, limit: 300, windowSec: 60 }]);

export const allowWebImage = (headers: Headers, botId: string, visitorId: string): Promise<boolean> =>
  hit([
    { name: 'web-image', subject: `${botId}\n${visitorId}`, limit: 10, windowSec: 600 },
    { name: 'web-image-ip', subject: trustedClientIp(headers), limit: 30, windowSec: 600 },
    // 比机器人一天的总数少得多，免得一个人占完
    { name: 'web-image-day', subject: `${botId}\n${visitorId}`, limit: 20, windowSec: 86_400 },
    { name: 'web-image-ip-day', subject: trustedClientIp(headers), limit: 40, windowSec: 86_400 },
  ]);

/** 本进程里这一分钟的次数。不用等 Redis，它出错时也管用 */
const thisMinute = { minute: 0, counts: new Map<string, number>() };
function hitHere(key: string, limit: number): boolean {
  const minute = Math.floor(Date.now() / 60_000);
  if (minute !== thisMinute.minute || thisMinute.counts.size > 50_000) {
    thisMinute.minute = minute;
    thisMinute.counts.clear();
  }
  const count = (thisMinute.counts.get(key) ?? 0) + 1;
  thisMinute.counts.set(key, count);
  return count <= limit;
}

const countHere = (key: string) => (thisMinute.minute === Math.floor(Date.now() / 60_000) ? (thisMinute.counts.get(key) ?? 0) : 0);

/** 自动消息的接收地址，还没查是哪一条时。GitHub 和表单的服务器替很多人发，同一个来源不能限得太紧；也不设总数，不然谁都能把别人的挡在外面 */
export function allowHookCaller(headers: Headers): boolean {
  const ip = trustedClientIp(headers);
  return !ip || (countHere(`hook-wrong:${ip}`) < 300 && hitHere(`hook-ip:${ip}`, 1200));
}
/** 地址不对的。一直在乱猜的来源，后面的不再查 */
export const noteWrongHook = (headers: Headers): void => void hitHere(`hook-wrong:${trustedClientIp(headers) ?? ''}`, 300);

/** 每个地址每分钟 60 条。超了自己那份的不再算进这个人的总数，免得一个地址把别的都挡住 */
export const allowHook = async (noticeId: string, ownerId: string): Promise<boolean> =>
  hitHere(`hook-notice:${noticeId}`, 60) && (await hit([{ name: 'hook', subject: noticeId, limit: 60, windowSec: 60 }])) && hit([{ name: 'hook-owner', subject: ownerId, limit: 300, windowSec: 60 }]);

/** 网页聊天换自己的域名 */
export const allowWebDomain = (userId: string): Promise<boolean> => hit([{ name: 'web-domain', subject: userId, limit: 10, windowSec: 86_400 }]);

export type FlowRequestKind = 'api' | 'ai' | 'bot';

/** 流程向外发的请求，按机器人归属的用户计数 */
export async function allowFlowRequest(
  kind: FlowRequestKind,
  ownerId: string,
  perMinute: number
): Promise<boolean> {
  return hit([{ name: `flow-${kind}`, subject: ownerId, limit: perMinute, windowSec: 60 }]);
}

/** 控制台从平台读取联系人时，与流程里的机器人操作共用次数 */
export async function allowBotAction(ownerId: string): Promise<boolean> {
  const limits = (await getPaidRateLimits(ownerId)) ?? (await getPlatformSettings());
  const limit = limits.botActionsPerMinutePerUser;
  return limit === 0 || allowFlowRequest('bot', ownerId, limit);
}

/** 收到不认识的个人账号的消息时，向 Telegram 查是谁的。陌生人也能触发 */
export async function allowAccountLookup(botId: string, link: string): Promise<boolean> {
  return hit([
    { name: 'account-lookup-link', subject: `${botId}:${link}`, limit: 3, windowSec: 3600 },
    { name: 'account-lookup', subject: botId, limit: 60, windowSec: 60 },
  ]);
}

/** 用个人账号替主人回同一个人。真人聊天一小时很少超过这么多句 */
export async function allowPersonalReply(chat: string): Promise<boolean> {
  return hit([{ name: 'personal-reply', subject: chat, limit: 40, windowSec: 3600 }]);
}

/** 建机器人用的那个 Telegram 账号谁都能找到，同一个人发得太多就不理 */
export const allowManagerReply = (telegramUserId: number, kind: 'start' | 'other'): Promise<boolean> =>
  hit([{ name: `telegram-manager-${kind}`, subject: String(telegramUserId), limit: kind === 'start' ? 20 : 5, windowSec: 600 }]);

/** 控制台代用户调用大模型时，与流程里的大模型请求共用次数 */
export async function allowAiRequest(ownerId: string): Promise<boolean> {
  const limits = (await getPaidRateLimits(ownerId)) ?? (await getPlatformSettings());
  const limit = limits.aiRequestsPerMinutePerUser;
  return limit === 0 || allowFlowRequest('ai', ownerId, limit);
}

/** 连助手账号时，一个人在一个机器人上能试几次码 */
export const allowLinkTry = (botId: string, peerId: string): Promise<boolean> => hit([{ name: 'assistant-link', subject: `${botId}\n${peerId}`, limit: 5, windowSec: 600 }]);

/** 别人找私人助手，一小时最多告诉他三次 */
export const allowStrangerReply = (botId: string, peerId: string): Promise<boolean> => hit([{ name: 'assistant-stranger', subject: `${botId}\n${peerId}`, limit: 3, windowSec: 3600 }]);

/** 助手替主人读转来的网页 */
export const allowPageRead = (personId: string): Promise<boolean> => hit([{ name: 'assistant-page', subject: personId, limit: 30, windowSec: 86_400 }]);
