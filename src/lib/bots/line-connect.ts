import { LineApiError, LineBot } from '@/adapters/line/bot';
import { getPublicAppUrl } from '@/lib/runtime/public-url';
import { allowBotAction } from '@/lib/security/rate-limit';
import type { BotConfig } from '@/types';

/** 保存前核对 LINE 的 token，没起名字时用它在 LINE 上的名称。有问题时返回 `Api.*` 里的提示键 */
export async function prepareLine(bot: BotConfig, checkToken = true): Promise<'tooManyRequests' | 'lineTokenInvalid' | null> {
  for (const key of ['channelSecret', 'accessToken']) bot.config[key] = String(bot.config[key] ?? '').trim();
  if (!checkToken || !bot.config.accessToken) return null;
  // 混进了看不见的字符或中文时请求发不出去
  if (!/^[\x21-\x7e]+$/.test(String(bot.config.accessToken))) return 'lineTokenInvalid';
  if (!(await allowBotAction(bot.ownerId || 'global'))) return 'tooManyRequests';
  try {
    const { userId, displayName } = await new LineBot(bot).getInfo();
    bot.config.lineUserId = userId;
    bot.name ||= displayName;
    return null;
  } catch (e) {
    // 只有 LINE 明确拒绝时才算填错；网络不通时照常保存
    return e instanceof LineApiError && e.status === 401 ? 'lineTokenInvalid' : null;
  }
}

/** 把接收地址填到 LINE。没填上时页面上仍有地址可以复制，不影响接入 */
export async function connectLine(bot: BotConfig): Promise<void> {
  const root = getPublicAppUrl();
  if (!root.startsWith('https://')) return;
  await new LineBot(bot).setWebhook(`${root}/api/webhook/line/${bot.id}`).catch((e) => console.warn('[LINE] set webhook failed', e));
}
