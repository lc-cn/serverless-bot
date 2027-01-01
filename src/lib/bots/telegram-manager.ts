import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { openString, sealString } from '@/lib/crypto/secret-box';
import { db } from '@/lib/data-layer';
import { getSqlDialect } from '@/lib/database/sql-dialect';
import { outboundFetch } from '@/lib/http/outbound-fetch';
import { platformFetch } from '@/lib/http/platform-fetch';
import { getPublicAppUrl } from '@/lib/runtime/public-url';
import { staleCache } from '@/lib/shared/stale-cache';

/**
 * 平台自己的“管理机器人”：用户在 Telegram 里点一下就能建好机器人，Token 由它代为取得。
 * 要先在 BotFather 里给它打开 Bot Management Mode。https://core.telegram.org/bots/features#managed-bots
 *
 * 它的 Token 能取到所有经它建的机器人的 Token，所以加密保存，也从不返回给浏览器。
 */

export const TELEGRAM_MANAGER_ID = 'telegram_manager';

export const telegramManagerSchema = z.object({
  token: z.string().min(1),
  /** Telegram 每次推送都带着它，用来认出是 Telegram 发来的 */
  secret: z.string().min(1),
  username: z.string().min(1),
  /** 保存的时间，毫秒。之前的投递失败不算现在的 */
  savedAt: z.number().default(0),
});
export type TelegramManager = z.infer<typeof telegramManagerSchema>;

export const mapManagerSecrets = (manager: TelegramManager, fn: (value: string, context: string) => string): TelegramManager => ({
  ...manager,
  token: fn(manager.token, 'telegram_manager:token'),
  secret: fn(manager.secret, 'telegram_manager:secret'),
});

/** Telegram 的接口，出错时抛出它给的说明 */
export async function callTelegram<T>(token: string, method: string, params: Record<string, unknown> = {}): Promise<T> {
  const response = await platformFetch(
    `https://api.telegram.org/bot${token}/${method}`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params) },
    outboundFetch,
  );
  const data = (await response.json().catch(() => null)) as { ok?: boolean; result?: T; description?: string } | null;
  if (!data?.ok) throw new Error(data?.description || `Telegram API error (status ${response.status})`);
  return data.result as T;
}

const readRow = () => db.queryOne<{ settings_json: string }>('SELECT settings_json FROM platform_settings WHERE id = ?', [TELEGRAM_MANAGER_ID]);
const open = (json: string) => mapManagerSecrets(telegramManagerSchema.parse(JSON.parse(json)), openString);

async function read(): Promise<TelegramManager | null> {
  const row = await readRow();
  return row ? open(row.settings_json) : null;
}

/** 原来的设置。解不开时当作没有，好让管理员重新填；数据库读不了时抛错，不去动 Telegram 那边 */
async function readBefore(): Promise<TelegramManager | null> {
  const row = await readRow();
  try {
    return row ? open(row.settings_json) : null;
  } catch {
    return null;
  }
}

const cache = staleCache('telegram-manager', read, { freshMs: 5_000, staleMs: 60_000 });

/** 没有设置时是 null；读不出来时抛错 */
export const readTelegramManager = (): Promise<TelegramManager | null> => cache.get('default');

/** 读不出来时当作没有设置，用户照旧填 Token */
export const getTelegramManager = (): Promise<TelegramManager | null> =>
  readTelegramManager().catch((e) => {
    console.error('[telegram-manager] 读取失败，按没有设置处理', e);
    return null;
  });

const webhookUrl = () => `${getPublicAppUrl()}/api/webhook/telegram-manager`;

const connect = ({ token, secret }: TelegramManager) =>
  callTelegram(token, 'setWebhook', { url: webhookUrl(), secret_token: secret, allowed_updates: ['message'] });

/** Telegram 最近一次投递失败在这段时间内，才算正在出错 */
const FAILING_MS = 10 * 60_000;

export type ManagerProblem = 'noPublicUrl' | 'tokenInvalid' | 'notManager' | 'inUse' | 'connectFailed';

/** 核对并接上管理机器人，有问题时返回原因，原来的设置不变 */
export async function saveTelegramManager(token: string): Promise<ManagerProblem | null> {
  if (!getPublicAppUrl().startsWith('https://')) return 'noPublicUrl';
  const before = await readBefore();
  let username = '';
  try {
    const me = await callTelegram<{ username?: string; can_manage_bots?: boolean }>(token, 'getMe');
    if (!me.can_manage_bots || !me.username) return 'notManager';
    username = me.username;
    // 正在别处用着的机器人，接过来就收不到它原来的消息了
    const { url } = await callTelegram<{ url?: string }>(token, 'getWebhookInfo');
    if (url && url !== webhookUrl() && token !== before?.token) return 'inUse';
  } catch (e) {
    return /unauthorized|not found/i.test(String(e)) ? 'tokenInvalid' : 'connectFailed';
  }

  const manager = { token, secret: randomBytes(24).toString('base64url'), username, savedAt: Date.now() };
  const json = JSON.stringify(mapManagerSecrets(manager, sealString));
  try {
    await connect(manager);
  } catch {
    return 'connectFailed';
  }
  const write = db.execute(
    getSqlDialect() === 'mysql'
      ? `INSERT INTO platform_settings (id, settings_json, updated_at) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE settings_json = VALUES(settings_json), updated_at = VALUES(updated_at)`
      : `INSERT INTO platform_settings (id, settings_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = excluded.updated_at`,
    [TELEGRAM_MANAGER_ID, json, new Date().toISOString()],
  );
  await write.catch(async (e) => {
    // 没存上：Telegram 那边换回原来的，不然两边的密钥对不上，什么都收不到
    await (before?.token === token ? connect(before) : callTelegram(token, 'deleteWebhook')).catch(() => undefined);
    throw e;
  });
  cache.clear();
  if (before && before.username !== username) await callTelegram(before.token, 'deleteWebhook').catch(() => undefined);
  return null;
}

/** 不再提供一键创建。已经建好的机器人照常使用 */
export async function removeTelegramManager(): Promise<void> {
  const before = await readBefore();
  await db.execute('DELETE FROM platform_settings WHERE id = ?', [TELEGRAM_MANAGER_ID]);
  cache.clear();
  if (before) await callTelegram(before.token, 'deleteWebhook').catch(() => undefined);
}

export type ManagerStatus = { username: string; state: 'ready' | ManagerProblem | 'unknown' } | null;

/** 给管理员看现在能不能用 */
export async function telegramManagerStatus(): Promise<ManagerStatus> {
  const manager = await readTelegramManager();
  if (!manager) return null;
  const { token, username, savedAt } = manager;
  try {
    const [me, hook] = await Promise.all([
      callTelegram<{ can_manage_bots?: boolean }>(token, 'getMe'),
      callTelegram<{ url?: string; last_error_date?: number }>(token, 'getWebhookInfo'),
    ]);
    const failedAt = (hook.last_error_date ?? 0) * 1000;
    const failing = failedAt > savedAt && Date.now() - failedAt < FAILING_MS;
    return { username, state: !me.can_manage_bots ? 'notManager' : hook.url !== webhookUrl() || failing ? 'connectFailed' : 'ready' };
  } catch (e) {
    return { username, state: /unauthorized|not found/i.test(String(e)) ? 'tokenInvalid' : 'unknown' };
  }
}
