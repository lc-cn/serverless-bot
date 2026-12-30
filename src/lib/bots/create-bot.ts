import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { adapterRegistry } from '@/core';
import { trackOneTrackServerEvent } from '@/lib/analytics/onetrack';
import { apiMessage } from '@/lib/i18n/api-message';
import { deleteBot, getBotsByPlatform, saveBot, storage } from '@/lib/persistence';
import { createWithinLimit } from '@/lib/security/resource-limits';
import { generateId } from '@/lib/shared/utils';
import type { BotConfig } from '@/types';
import { DEFAULT_BOT_SETTINGS, saveBotSettings } from './bot-settings';
import { missingBotFields } from './bot-secrets';
import { connectDiscord, prepareDiscord } from './discord-connect';
import { connectLine, prepareLine } from './line-connect';
import { prepareQQ } from './prepare-qq';
import { prepareTelegram } from './prepare-telegram';
import { canHoldSockets, syncQQSockets, waitForSocket } from './qq-socket';
import { connectTelegram } from './telegram-connect';
import { isWebhookSeen } from './webhook-seen';
import '@/adapters';
import { isBotOn } from '@/lib/bots/is-bot-on';

type Created = { bot: BotConfig; connection: Awaited<ReturnType<typeof connectTelegram | typeof connectDiscord>> | null };

/** 检查、保存并接通一个新机器人；填的内容不对或超过数量时返回要给浏览器的响应 */
export async function createBot(
  user: { id: string; permissions?: string[] },
  input: { platform: string; name?: unknown; enabled?: boolean; config?: Record<string, unknown> },
): Promise<Created | NextResponse> {
  const { platform } = input;
  const adapter = adapterRegistry.get(platform);
  if (!adapter) return NextResponse.json({ error: 'Platform not supported' }, { status: 404 });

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
  // 公众平台要求两边填同一个 Token，没填就生成一个，在机器人页面给主人复制过去
  if (platform === 'wechat_mp' && !String(bot.config.token ?? '').trim()) {
    bot.config.token = randomBytes(16).toString('hex');
  }
  // 由我们去连 QQ，不用主人填地址
  const byQQSocket = platform === 'qq' && canHoldSockets();
  if (byQQSocket) {
    // 同一个 QQ 机器人连两次会回两遍，所以再添加一次只是换密钥
    const existing = (await getBotsByPlatform('qq', user.id)).find((b) => b.config.appId && b.config.appId === bot.config.appId);
    if (existing) return { bot: await renewQQ(existing, bot.config.appSecret), connection: null };
    bot.config.receive = 'socket';
  }
  bot.name ||= adapter.getInfo().name;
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
  }).catch((e) => console.warn('[bots] default settings not saved', e));

  if (platform === 'line') await connectLine(bot);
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

async function renewQQ(existing: BotConfig, appSecret: unknown): Promise<BotConfig> {
  const config: BotConfig['config'] = { ...existing.config, appSecret };
  // 以前填好地址的照旧
  if (!config.receive && !(await isWebhookSeen(existing.id))) config.receive = 'socket';
  const bot = { ...existing, configUnreadable: undefined, config, updatedAt: Date.now() };
  await storage.updateBot(bot);
  await syncQQSockets();
  if (isBotOn(bot) && config.receive) await waitForSocket(bot.id);
  return bot;
}
