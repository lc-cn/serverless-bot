import { QQBot } from '@/adapters/qq/bot';
import { platformFetch } from '@/lib/http/platform-fetch';
import { allowBotAction } from '@/lib/security/rate-limit';
import type { BotConfig } from '@/types';

/** 保存前核对 AppID 和 AppSecret，没起名字时用它在 QQ 上的名字。有问题时返回 `Api.*` 里的提示键 */
export async function prepareQQ(bot: BotConfig, checkSecret = true): Promise<'tooManyRequests' | 'qqSecretInvalid' | null> {
  for (const key of ['appId', 'appSecret']) bot.config[key] = String(bot.config[key] ?? '').trim();
  const { appId, appSecret } = bot.config;
  if (!checkSecret || !appId || !appSecret) return null;
  if (!(await allowBotAction(bot.ownerId || 'global'))) return 'tooManyRequests';
  const reply = (await platformFetch('https://bots.qq.com/app/getAppAccessToken', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ appId, clientSecret: appSecret }),
  })
    .then((res) => (res.status < 500 && res.status !== 429 ? res.json() : null))
    .catch(() => null)) as { access_token?: string; code?: number } | null;
  // 只有 QQ 明确拒绝时才算填错；网络不通时照常保存
  if (reply && !reply.access_token && reply.code) return 'qqSecretInvalid';
  if (reply?.access_token) bot.name ||= await new QQBot(bot).getName();
  return null;
}
