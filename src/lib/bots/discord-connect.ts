import { DiscordBot, type DiscordApp } from '@/adapters/discord/bot';
import { ASK_ABOUT_COMMAND, ASK_COMMAND, PRIVATE_OPTION, TEXT_OPTION } from '@/adapters/discord/interaction';
import { getPublicAppUrl } from '@/lib/runtime/public-url';
import { allowBotAction } from '@/lib/security/rate-limit';
import type { BotConfig } from '@/types';
import { liveState } from './discord-socket';
import type { BotConnection } from './telegram-connect';

/** 有了 Token，应用的其他设置都由我们填好：接收地址、提问用的命令、邀请网址 */

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** Discord 明确说不认这个 Token */
const isRejected = (e: unknown) => /Discord API error: 401/.test(message(e));
const addressOf = (botId: string) => `${getPublicAppUrl()}/api/webhook/discord/${botId}`;

/** 加进服务器时要的权限：看频道、发消息、贴图和文件、加表情、看以前的消息、在讨论串里说话、开讨论串；管理群要用的管理消息、禁言成员、移出成员 */
const PERMISSIONS = [10, 11, 14, 15, 6, 16, 38, 35, 13, 40, 1].reduce((sum, bit) => sum | (BigInt(1) << BigInt(bit)), BigInt(0));
export const inviteUrl = (appId: string) =>
  `https://discord.com/oauth2/authorize?client_id=${appId}&scope=bot+applications.commands&permissions=${PERMISSIONS}`;

const zh = (name: string) => ({ 'zh-CN': name, 'zh-TW': name });
/** 只在服务器里和机器人的私聊里能用，不出现在别人之间的私聊里 */
export const SERVER_AND_DM = [0, 1];

/** 命令后面能写的内容：一段话、一个文件，以及要不要只给自己看 */
export const askOptions = (textLabel: string) => [
  { type: 3, name: TEXT_OPTION, name_localizations: zh('内容'), description: textLabel, required: true, max_length: 4000 },
  { type: 11, name: 'file', name_localizations: zh('文件'), description: 'Picture or file', description_localizations: zh('图片或文件') },
  { type: 5, name: PRIVATE_OPTION, name_localizations: zh('仅自己可见'), description: 'Only you can see the answer', description_localizations: zh('回答只有你看得到') },
];

const DEFAULT_COMMANDS = [
  {
    type: 1,
    name: ASK_COMMAND,
    description: 'Ask a question',
    description_localizations: zh('向机器人提问'),
    options: askOptions('Your question').map((o) => (o.name === TEXT_OPTION ? { ...o, description_localizations: zh('想问什么') } : o)),
    contexts: SERVER_AND_DM,
  },
  { type: 3, name: ASK_ABOUT_COMMAND, name_localizations: zh('让机器人回答'), contexts: SERVER_AND_DM },
];

/**
 * 保存前核对 Token，补上 Public Key 和名称（直接写进 bot）。
 * 有问题时返回 `Api.*` 里的提示键。
 */
export async function prepareDiscord(bot: BotConfig): Promise<'tooManyRequests' | 'discordTokenInvalid' | 'discordUnreachable' | null> {
  bot.config.token = String(bot.config.token ?? '').trim();
  if (!bot.config.token) return null;
  if (!(await allowBotAction(bot.ownerId || 'global'))) return 'tooManyRequests';
  try {
    const app = await new DiscordBot(bot).getApp();
    bot.config.publicKey = app.verify_key;
    bot.name ||= app.name;
    return null;
  } catch (e) {
    if (isRejected(e)) return 'discordTokenInvalid';
    // 查不到时，自己填了 Public Key 的照样能存
    return String(bot.config.publicKey ?? '').trim() ? null : 'discordUnreachable';
  }
}

/** 机器人被装进账号时的通知；没有它不影响收发消息 */
async function subscribeEvents(client: DiscordBot, app: DiscordApp, url: string): Promise<void> {
  const current = app.event_webhooks_url;
  if (current === url && app.event_webhooks_status === 2) return;
  // 主人自己填的别处的地址不动；以前接入本站、已经删掉的机器人留下的地址可以换掉
  if (current && !current.includes('/api/webhook/discord/')) return;
  await client.editApp({ event_webhooks_url: url, event_webhooks_status: 2, event_webhooks_types: ['APPLICATION_AUTHORIZED', 'APPLICATION_DEAUTHORIZED'] });
}

/** 一条命令都没有时，别人没法和机器人说话，先建好提问用的 */
async function addCommands(client: DiscordBot, app: DiscordApp): Promise<void> {
  if ((await client.listCommands(app.id)).length > 0) return;
  for (const command of DEFAULT_COMMANDS) await client.saveCommand(app.id, command);
}

/** 让 Discord 把消息发到本站。保存地址时 Discord 会当场访问它，所以机器人要先存好 */
export async function connectDiscord(bot: BotConfig): Promise<BotConnection> {
  if (!getPublicAppUrl()) return { state: 'not_connected', detail: 'NEXTAUTH_URL is not set' };
  const client = new DiscordBot(bot);
  const url = addressOf(bot.id);
  try {
    const app = await client.editApp({ interactions_endpoint_url: url });
    for (const extra of [() => addCommands(client, app), () => subscribeEvents(client, app, url)]) {
      await extra().catch((e) => console.warn('[Discord] setup failed', { botId: bot.id, error: message(e) }));
    }
    return { state: 'connected' };
  } catch (e) {
    return { state: 'not_connected', detail: message(e), live: liveState(bot) };
  }
}

/** 删除机器人时，不再让 Discord 往本站发；接收地址已经改到别处的不动 */
export async function disconnectDiscord(bot: BotConfig): Promise<void> {
  if (!bot.config.token) return;
  const url = addressOf(bot.id);
  try {
    const client = new DiscordBot(bot);
    const app = await client.getApp();
    if (app.interactions_endpoint_url === url) await client.editApp({ interactions_endpoint_url: null });
    if (app.event_webhooks_url === url) await client.editApp({ event_webhooks_status: 1 });
  } catch (e) {
    console.warn('[Discord] disconnect failed', { botId: bot.id, error: message(e) });
  }
}

export async function discordConnection(bot: BotConfig): Promise<BotConnection> {
  try {
    const client = new DiscordBot(bot);
    const app = await client.getApp();
    const url = addressOf(bot.id);
    const base = { username: app.bot?.username ?? app.name, invite: inviteUrl(app.id), servers: app.approximate_guild_count, live: liveState(bot, app) };
    if (!app.interactions_endpoint_url) return { ...base, state: 'not_connected' };
    if (app.interactions_endpoint_url !== url) return { ...base, state: 'elsewhere' };
    // 以前自己填地址接入的，还收不到“被安装”这类通知，顺手补上
    await subscribeEvents(client, app, url).catch((e) => console.warn('[Discord] subscribe failed', { botId: bot.id, error: message(e) }));
    return { ...base, state: 'connected' };
  } catch (e) {
    return { state: 'unknown', detail: message(e), live: liveState(bot) };
  }
}
