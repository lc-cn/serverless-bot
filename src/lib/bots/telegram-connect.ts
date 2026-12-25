import { randomBytes } from 'node:crypto';
import { TelegramBot } from '@/adapters/telegram/bot';
import { noteConnections, personalAccounts, type PersonalAccount } from '@/adapters/telegram/personal-accounts';
import { getPublicAppUrl } from '@/lib/runtime/public-url';
import type { DiscordLive } from './discord-socket';
import type { BotConfig } from '@/types';

export type BotConnection = {
  /** connected 已接通；not_connected 没有设置接收地址；elsewhere 接收地址指向别处；failing 平台投递出错；unknown 查不到 */
  state: 'connected' | 'not_connected' | 'elsewhere' | 'failing' | 'unknown';
  /** 平台返回的原因 */
  detail?: string;
  /** 平台上还没投递的消息数 */
  pending?: number;
  username?: string;
  /** 接到个人账号：canConnect 在 BotFather 里打开了没有，accounts 已经接到谁的账号 */
  business?: { canConnect: boolean; accounts: PersonalAccount[] };
  /** 把机器人加进服务器的网址，和已经加进了几个（Discord） */
  invite?: string;
  servers?: number;
  /** 频道里的普通消息收不收（Discord） */
  live?: DiscordLive;
};

/** Telegram 只接受这些字符，最长 256 位 */
const SECRET_PATTERN = /^[A-Za-z0-9_-]{1,256}$/;
/** 平台最近一次投递失败在这段时间内，才算正在出错 */
const FAILING_WINDOW_MS = 10 * 60_000;

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

function webhookUrl(botId: string): string {
  return `${getPublicAppUrl()}/api/webhook/telegram/${botId}`;
}

export function newWebhookSecret(): string {
  return randomBytes(24).toString('base64url');
}

export function isValidWebhookSecret(secret: string): boolean {
  return SECRET_PATTERN.test(secret);
}

/** Token 是否有效，以及机器人在 Telegram 上的名称。只有 Telegram 明确拒绝时才算无效，网络不通时返回 unknown */
export async function checkTelegramToken(
  bot: BotConfig,
): Promise<{ state: 'valid'; name: string } | { state: 'invalid' | 'unknown' }> {
  try {
    return { state: 'valid', name: (await new TelegramBot(bot).getMe()).name };
  } catch (e) {
    return { state: /unauthorized|not found/i.test(errorMessage(e)) ? 'invalid' : 'unknown' };
  }
}

/** 让 Telegram 把消息发到本站 */
export async function connectTelegram(bot: BotConfig): Promise<BotConnection> {
  try {
    await new TelegramBot(bot).setWebhook(webhookUrl(bot.id), String(bot.config.secret ?? ''));
    return { state: 'connected' };
  } catch (e) {
    return { state: 'not_connected', detail: errorMessage(e) };
  }
}

/** 以前接入的机器人收不到进群申请这些事：开始用到时，让 Telegram 也发过来。接收地址不在本站的不动 */
export async function receiveEverything(bot: BotConfig): Promise<BotConnection['state']> {
  try {
    const hook = await new TelegramBot(bot).getWebhook();
    if (hook.url !== webhookUrl(bot.id)) return hook.url ? 'elsewhere' : 'not_connected';
    return hook.complete ? 'connected' : (await connectTelegram(bot)).state;
  } catch {
    return 'unknown';
  }
}

/** 停用或删除机器人时，不再让 Telegram 往本站发消息；接收地址已经改到别处的不动 */
export async function disconnectTelegram(bot: BotConfig): Promise<void> {
  if (!bot.config.accessToken) return;
  try {
    const client = new TelegramBot(bot);
    if ((await client.getWebhook()).url === webhookUrl(bot.id)) await client.deleteWebhook();
  } catch (e) {
    console.warn('[Telegram] disconnect failed', { botId: bot.id, error: errorMessage(e) });
  }
}

/** 停用期间断开、改权限的通知收不到，打开页面时对一遍 */
async function accountsOf(botId: string, client: TelegramBot): Promise<PersonalAccount[]> {
  const known = (await personalAccounts(botId)).filter((a) => a.connected);
  const now = await Promise.all(known.map((a) => client.getConnection(a.link).catch(() => null)));
  await noteConnections(botId, now.filter((x) => x !== null)).catch((e) => console.warn('[Telegram] note connections failed', errorMessage(e)));
  return personalAccounts(botId);
}

export async function telegramConnection(bot: BotConfig): Promise<BotConnection> {
  try {
    const client = new TelegramBot(bot);
    const [me, hook, accounts] = await Promise.all([client.getMe(), client.getWebhook(), accountsOf(bot.id, client)]);
    const base = { username: me.username, pending: hook.pending, business: { canConnect: me.canConnect, accounts: accounts } };
    if (!hook.url) return { ...base, state: 'not_connected' };
    if (hook.url !== webhookUrl(bot.id)) return { ...base, state: 'elsewhere' };
    // 以前接入的，补上后来才支持的事件
    if (!hook.complete) await client.setWebhook(hook.url, String(bot.config.secret ?? '')).catch(() => undefined);
    if (hook.lastError && Date.now() - (hook.lastErrorAt ?? 0) < FAILING_WINDOW_MS) {
      return { ...base, state: 'failing', detail: hook.lastError };
    }
    return { ...base, state: 'connected' };
  } catch (e) {
    // 连不上 Telegram 时也要能停用已经接上的账号
    const accounts = await personalAccounts(bot.id).catch(() => []);
    return { state: 'unknown', detail: errorMessage(e), ...(accounts.length ? { business: { canConnect: true, accounts } } : {}) };
  }
}
