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

const failureKey = (botId: string) => `bots:last-failure:${botId}`;

/** 24 小时内最近一次自动回复失败；同一个流程恢复正常后会清除 */
export async function getLastFailure(botId: string): Promise<BotFailure | null> {
  return getKvRedis().get<BotFailure>(failureKey(botId));
}

/** 流程成功运行后调用：之前就是它出的错，说明已经修好 */
export async function clearFailure(botId: string, succeededFlowIds: string[]): Promise<void> {
  if (succeededFlowIds.length === 0) return;
  const last = await getLastFailure(botId);
  if (last && succeededFlowIds.includes(last.flowId)) await getKvRedis().del(failureKey(botId));
}

/** 记下这次失败，并给机器人的主人发邮件（同一个机器人 6 小时最多一封） */
export async function reportFailure(bot: Bot, failure: BotFailure, email: boolean): Promise<void> {
  const kv = getKvRedis();
  const error = failure.error.slice(0, 500);
  await kv.set(failureKey(bot.id), { ...failure, error }, { ex: SHOW_SEC });
  if (!email || !bot.ownerId) return;

  const settings = await getAuthSettings();
  if (getSmtpReadyError(settings)) return;
  const to = (await storage.getUser(bot.ownerId))?.email;
  if (!to) return;
  if ((await kv.set(`bots:failure-email:${bot.id}`, 1, { nx: true, ex: EMAIL_INTERVAL_SEC })) == null) return;

  const url = `${getPublicAppUrl()}/zh-CN/adapter/${bot.platform}/${encodeURIComponent(bot.id)}`;
  const send = () =>
    sendSmtpMail(settings, {
      to,
      subject: `机器人「${bot.name.replace(/[\r\n]/g, ' ')}」自动回复出错`,
      text: [
        `机器人「${bot.name}」刚才有一条消息没有处理成功。`,
        `原因：${error}`,
        `查看运行记录：${url}`,
        '问题没有解决时，每 6 小时最多提醒一次。可以在机器人的“设置”里关闭邮件提醒。',
      ].join('\n\n'),
    }).catch((e) => console.error('[FailureAlert] email failed', e));
  // 发信可能要几秒，不耽误给平台的响应
  try {
    after(send);
  } catch {
    void send();
  }
}
