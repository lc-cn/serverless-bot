import { after } from 'next/server';
import type { Bot } from '@/core/bot';
import { getAuthSettings } from '@/lib/auth/auth-settings';
import { getKvRedis } from '@/lib/data-layer';
import { getSmtpReadyError, sendSmtpMail } from '@/lib/mail/smtp';
import { storage } from '@/lib/persistence';
import { getPublicAppUrl } from '@/lib/runtime/public-url';

export type BotFailure = { at: number; flowId: string; error: string };

const SHOW_SEC = 24 * 60 * 60;
const EMAIL_INTERVAL_SEC = 6 * 60 * 60;

export const failureKey = (botId: string) => `bots:last-failure:${botId}`;

/** 24 小时内最近一次自动回复失败；同一个流程恢复正常后会清除 */
export async function getLastFailure(botId: string): Promise<BotFailure | null> {
  return getKvRedis().get<BotFailure>(failureKey(botId));
}

async function clearLastFailure(botId: string): Promise<void> {
  await getKvRedis().del(failureKey(botId));
}

/** 流程成功运行后调用：之前就是它出的错，说明已经修好 */
export async function clearFailure(botId: string, succeededFlowIds: string[]): Promise<void> {
  if (succeededFlowIds.length === 0) return;
  const last = await getLastFailure(botId);
  if (last && succeededFlowIds.includes(last.flowId)) await clearLastFailure(botId);
}

/** 记下这次失败，并给机器人的主人发邮件（每人 6 小时最多一封） */
export async function reportFailure(bot: Bot, failure: BotFailure, email: boolean): Promise<void> {
  const kv = getKvRedis();
  const error = failure.error.slice(0, 500);
  await kv.set(failureKey(bot.id), { ...failure, error }, { ex: SHOW_SEC });
  if (!email || !bot.ownerId) return;

  await emailOwner(
    bot.ownerId,
    { key: 'failure-email', everySec: EMAIL_INTERVAL_SEC },
    'Serverless Bot：自动回复出错 / An auto reply failed',
    [
      '你的机器人刚才有一条消息没有处理成功。原因和处理办法在机器人页面里：',
      'Your bot failed to handle a message. See the reason on the bot page:',
      `${getPublicAppUrl()}/dashboard`,
      '6 小时内最多提醒一次，可以在机器人的“设置”里关闭。',
      'Sent at most once every 6 hours. You can turn this off in the bot settings.',
    ],
  );
}

/** 能不能给他发邮件 */
export const emailReaches = async (ownerId: string): Promise<boolean> => !getSmtpReadyError(await getAuthSettings()) && Boolean((await storage.getUser(ownerId))?.email);

/**
 * 给机器人的主人发邮件，每人隔 everySec 最多一封。
 * 注册邮箱不一定验证过，机器人名称和错误原文都由用户填写，不放进邮件，避免被拿来给别人发垃圾内容
 */
export async function emailOwner(ownerId: string, limit: { key: string; everySec: number }, subject: string, lines: string[]): Promise<void> {
  const settings = await getAuthSettings();
  const to = (await storage.getUser(ownerId))?.email;
  if (getSmtpReadyError(settings) || !to) return;
  if ((await getKvRedis().set(`bots:${limit.key}:${ownerId}`, 1, { nx: true, ex: limit.everySec })) == null) return;

  const send = () => sendSmtpMail(settings, { to, subject, text: lines.join('\n\n') }).catch((e) => console.error('[FailureAlert] email failed', e));
  // 发信可能要几秒，不耽误给平台的响应
  try {
    after(send);
  } catch {
    void send();
  }
}
