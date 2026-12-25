import { allowBotAction } from '@/lib/security/rate-limit';
import type { BotConfig } from '@/types';
import { checkTelegramToken, isValidWebhookSecret, newWebhookSecret } from './telegram-connect';

/**
 * 保存前核对 Telegram 配置，补上没填的 Webhook Secret 和名称（直接写进 bot）。
 * 有问题时返回 `Api.*` 里的提示键。
 */
export async function prepareTelegram(
  bot: BotConfig,
  checkToken = true,
): Promise<'tooManyRequests' | 'telegramTokenInvalid' | 'telegramSecretInvalid' | null> {
  bot.config.accessToken = String(bot.config.accessToken ?? '').trim();
  const secret = String(bot.config.secret ?? '').trim();
  if (secret && !isValidWebhookSecret(secret)) return 'telegramSecretInvalid';
  bot.config.secret = secret || newWebhookSecret();
  if (!checkToken || !bot.config.accessToken) return null;
  if (!(await allowBotAction(bot.ownerId || 'global'))) return 'tooManyRequests';
  const checked = await checkTelegramToken(bot);
  if (checked.state === 'invalid') return 'telegramTokenInvalid';
  // 没起名字时用它在 Telegram 上的名称
  if (checked.state === 'valid') bot.name ||= checked.name;
  return null;
}
