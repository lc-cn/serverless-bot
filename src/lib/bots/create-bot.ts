import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { adapterRegistry } from '@/core';
import { trackOneTrackServerEvent } from '@/lib/analytics/onetrack';
import { forgetLoggedOut } from '@/lib/assistant/elsewhere';
import { apiMessage } from '@/lib/i18n/api-message';
import { deleteBot, getBotsByPlatform, saveBot, storage } from '@/lib/persistence';
import { createWithinLimit } from '@/lib/security/resource-limits';
import { generateId } from '@/lib/shared/utils';
import type { BotConfig } from '@/types';
import { DEFAULT_BOT_SETTINGS, saveBotSettings } from './bot-settings';
import { missingBotFields } from './bot-secrets';
import { syncClawPolls } from './claw-poll';
import { canScanClaw } from './claw-scan';
import { connectDiscord, prepareDiscord } from './discord-connect';
import { syncDiscordSockets } from './discord-socket';
import { connectLine, prepareLine } from './line-connect';
import { prepareQQ } from './prepare-qq';
import { prepareTelegram } from './prepare-telegram';
import { canHoldSockets, syncQQSockets, waitForSocket } from './qq-socket';
import { connectTelegram } from './telegram-connect';
import { isWebhookSeen, markWebhookSeen } from './webhook-seen';
import '@/adapters';
import { isBotOn } from '@/lib/bots/is-bot-on';

type Created = { /** 以前就接过，没有另外添加一个 */ existed?: boolean; bot: BotConfig; connection: Awaited<ReturnType<typeof connectTelegram | typeof connectDiscord>> | null };

/** 检查、保存并接通一个新机器人；填的内容不对或超过数量时返回要给浏览器的响应 */
export async function createBot(
  user: { id: string; permissions?: string[] },
  input: { platform: string; name?: unknown; enabled?: boolean; config?: Record<string, unknown>; /** 登录信息是刚扫码拿到的，不是谁填的 */ scanned?: boolean },
): Promise<Created | NextResponse> {
  const { platform } = input;
  const adapter = adapterRegistry.get(platform);
  // 个人微信在试用：只有管理员能接，也只能扫码
  if (!adapter || (platform === 'wechat_claw' && !(input.scanned && canScanClaw(user)))) return NextResponse.json({ error: 'Platform not supported' }, { status: 404 });

  const now = Date.now();
  const bot: BotConfig = {
    id: generateId(),
    platform,
    name: String(input.name ?? '').trim(),
    enabled: input.enabled ?? true,
    config: { ...input.config, receive: undefined },
    ownerId: user.id,
    createdAt: now,
    updatedAt: now,
  };

  if (platform === 'telegram') {
    const invalid = await prepareTelegram(bot);
    if (invalid) return NextResponse.json({ error: await apiMessage(invalid) }, { status: 400 });
  }
  if (platform === 'discord') {
    const invalid = await prepareDiscord(bot);
    if (invalid) return NextResponse.json({ error: await apiMessage(invalid) }, { status: 400 });
  }
  if (platform === 'line') {
    const invalid = await prepareLine(bot);
    if (invalid) return NextResponse.json({ error: await apiMessage(invalid) }, { status: 400 });
  }
  if (platform === 'qq') {
    const invalid = await prepareQQ(bot);
    if (invalid) return NextResponse.json({ error: await apiMessage(invalid) }, { status: 400 });
  }
  if (platform === 'wechat_mp') for (const key of ['appId', 'appSecret', 'token', 'encodingAESKey']) if (typeof bot.config[key] === 'string') bot.config[key] = bot.config[key].trim();
  // 由我们去连 QQ，不用主人填地址
  const byQQSocket = platform === 'qq' && canHoldSockets();
  if (byQQSocket) bot.config.receive = 'socket';
  // 平台只把消息发到一个地址，同一个机器人接两次，原来那个就收不到了
  const existing = platform in CREDENTIALS ? (await getBotsByPlatform(platform, user.id)).find((b) => isSameAccount(b, bot)) : undefined;
  if (existing) return renew(existing, bot);
  // 公众平台要求两边填同一个 Token，没填就生成一个，在机器人页面给主人复制过去
  if (platform === 'wechat_mp' && !bot.config.token) bot.config.token = randomBytes(16).toString('hex');
  bot.name ||= platform === 'wechat_claw' ? '微信助手' : adapter.getInfo().name;
  const missing = missingBotFields(bot);
  if (missing.length > 0) {
    return NextResponse.json({ error: await apiMessage('botFieldsMissing', { fields: missing.join('、') }) }, { status: 400 });
  }

  const limited = await createWithinLimit({
    user,
    resource: 'bots',
    save: () => saveBot(bot),
    undo: () => deleteBot(bot.id),
  });
  if (limited) return limited;

  // 先填好出错时的回复；群里默认不插话。没存上时按空的默认值运行，不影响接入
  await saveBotSettings(bot.id, {
    ...DEFAULT_BOT_SETTINGS,
    failureReply: await apiMessage('autoReply.defaultFailure'),
    groupMentionOnly: true,
    // 个人微信只能拿来自己用，不用再问
    ...(platform === 'wechat_claw' ? { uses: ['self' as const] } : {}),
  }).catch((e) => console.warn('[bots] default settings not saved', e));

  if (platform === 'line') await connectLine(bot);
  if (platform === 'wechat_claw') await startClaw(bot);
  if (byQQSocket && bot.enabled) {
    await syncQQSockets();
    // 接通了再打开机器人页面，免得先提示去填地址
    await waitForSocket(bot.id);
  }
  const connection =
    !bot.enabled ? null
    : platform === 'telegram' ? await connectTelegram(bot)
    : platform === 'discord' ? await connectDiscord(bot)
    : null;
  trackOneTrackServerEvent({
    event: 'bot_created',
    userId: user.id,
    properties: {
      platform_adapter: bot.platform,
      bot_id: bot.id,
      enabled: Boolean(bot.enabled),
      connected: connection ? connection.state === 'connected' : Boolean(bot.enabled && (platform === 'web' || byQQSocket)),
    },
  });
  return { bot, connection };
}

/** 哪几项能认出是平台上的哪个机器人，有一项一样就是同一个。LINE 的密钥会换，编号不变 */
const ACCOUNT: Record<string, string[]> = { telegram: ['accessToken'], discord: ['publicKey'], line: ['lineUserId', 'channelSecret'], wechat_mp: ['appId'], qq: ['appId'], wechat_claw: [] };
/** Telegram 的 token 换过以后，冒号前面的编号不变 */
const accountIn = ({ platform, config }: BotConfig, key: string) => (platform === 'telegram' ? String(config[key] ?? '').split(':')[0] : String(config[key] ?? '').trim());
/** 个人微信每扫一次都是新的编号，每人只接一个，再扫就是换成这一次的 */
const isSameAccount = (a: BotConfig, b: BotConfig) => b.platform === 'wechat_claw' || ACCOUNT[b.platform].some((key) => accountIn(b, key) !== '' && accountIn(a, key) === accountIn(b, key));
/** 再添加一次只是换成新填的密钥，没填的和其他设置都留着 */
const CREDENTIALS: Record<string, string[]> = { telegram: ['accessToken'], discord: ['token'], line: ['channelSecret', 'accessToken', 'lineUserId'], wechat_mp: ['appSecret', 'token', 'encodingAESKey'], qq: ['appSecret'], wechat_claw: ['botToken', 'baseUrl', 'botId', 'userId'] };

/** 刚扫过码就是接通了，第一次问可能要等半分钟才有回应 */
async function startClaw({ id: botId, ownerId }: BotConfig): Promise<void> {
  await syncClawPolls();
  await markWebhookSeen(botId);
  await forgetLoggedOut(botId, ownerId);
}

async function renew(existing: BotConfig, { config: given }: BotConfig): Promise<Created> {
  const config: BotConfig['config'] = { ...existing.config, ...Object.fromEntries(CREDENTIALS[existing.platform].flatMap((key) => (given[key] ? [[key, given[key]]] : []))) };
  const { platform } = existing;
  // 以前填好地址的 QQ 机器人照旧
  if (platform === 'qq' && canHoldSockets() && !config.receive && !(await isWebhookSeen(existing.id))) config.receive = 'socket';
  const bot = { ...existing, configUnreadable: undefined, config, updatedAt: Date.now() };
  await storage.updateBot(bot);
  if (platform === 'qq') await syncQQSockets();
  if (platform === 'discord') await syncDiscordSockets();
  if (platform === 'wechat_claw') await startClaw(bot);
  // 停着的只换密钥，不去接通
  if (!isBotOn(bot)) return { existed: true, bot, connection: null };
  if (platform === 'qq' && config.receive) await waitForSocket(bot.id);
  if (platform === 'line') await connectLine(bot);
  const connection = platform === 'telegram' ? await connectTelegram(bot) : platform === 'discord' ? await connectDiscord(bot) : null;
  return { existed: true, bot, connection };
}
