import { NextRequest, NextResponse } from 'next/server';
import { DiscordBot } from '@/adapters/discord/bot';
import { storage } from '@/lib/persistence';
import { apiRequireAuth, apiRequireWrite, userCanAccessBot } from '@/lib/auth/permissions';
import { mergeBotConfig, toPublicBot } from '@/lib/bots/bot-secrets';
import { removeBot } from '@/lib/bots/remove-bot';
import { syncClawPolls } from '@/lib/bots/claw-poll';
import { connectDiscord, prepareDiscord } from '@/lib/bots/discord-connect';
import { isLive, liveElsewhere, openIntents, syncDiscordSockets } from '@/lib/bots/discord-socket';
import { connectLine, prepareLine } from '@/lib/bots/line-connect';
import { syncQQSockets } from '@/lib/bots/qq-socket';
import { prepareQQ } from '@/lib/bots/prepare-qq';
import { prepareTelegram } from '@/lib/bots/prepare-telegram';
import { connectTelegram, disconnectTelegram } from '@/lib/bots/telegram-connect';
import { apiMessage } from '@/lib/i18n/api-message';
import { writeAuditLog } from '@/lib/audit';
import { trackOneTrackServerEvent } from '@/lib/analytics/onetrack';

interface RouteParams {
  params: Promise<{ platform: string; bot_id: string }>;
}

/**
 * 获取机器人详情
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { error, session } = await apiRequireAuth();
    if (error) return error;

    const { bot_id: botId } = await params;
    const bot = await storage.getBot(botId);

    if (!bot) {
      return NextResponse.json({ error: 'Bot not found' }, { status: 404 });
    }

    // 只允许所有者访问；没有归属的旧数据只给管理员
    if (!userCanAccessBot(session!, bot)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    return NextResponse.json({ bot: toPublicBot(bot) });
  } catch (error) {
    console.error('Failed to get bot:', error);
    return NextResponse.json(
      { error: 'Failed to get bot' },
      { status: 500 }
    );
  }
}

/**
 * 更新机器人配置
 */
export async function PUT(request: NextRequest, { params }: RouteParams) {
  try {
    const { error, session } = await apiRequireWrite('bots', 'update');
    if (error) return error;

    const { platform, bot_id: botId } = await params;
    const body = await request.json();

    const existing = await storage.getBot(botId);
    if (!existing) {
      return NextResponse.json({ error: 'Bot not found' }, { status: 404 });
    }

    // 只允许所有者访问；没有归属的旧数据只给管理员
    if (!userCanAccessBot(session!, existing)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    // 没有归属的机器人只执行全局流程；管理员可以认领，之后执行自己的流程
    const claimed = body.claim === true && !existing.ownerId;
    if (claimed) {
      if (!(await storage.claimUnownedBot(botId, session!.user.id))) {
        return NextResponse.json({ error: '机器人已有归属' }, { status: 409 });
      }
      existing.ownerId = session!.user.id;
    }

    const config = mergeBotConfig(existing.platform, existing.config, body.config ?? {});
    // 配置读不出来时，表单提交的空配置不算重新填写
    const refilled = Object.values(config).some((v) => v !== '' && v !== null);

    const botConfig = {
      ...existing,
      configUnreadable: (existing.configUnreadable && !refilled) || undefined,
      name: body.name ?? existing.name,
      enabled: body.enabled ?? existing.enabled,
      config,
      updatedAt: Date.now(),
    };

    const isTelegram = existing.platform === 'telegram';
    const tokenChanged = existing.config.accessToken !== config.accessToken;
    if (isTelegram && botConfig.enabled && config.accessToken) {
      const invalid = await prepareTelegram(botConfig, tokenChanged || !existing.enabled);
      if (invalid) return NextResponse.json({ error: await apiMessage(invalid) }, { status: 400 });
    }

    const discordChanged = existing.platform === 'discord' && existing.config.token !== config.token && Boolean(config.token);
    if (discordChanged) {
      const invalid = await prepareDiscord(botConfig);
      if (invalid) return NextResponse.json({ error: await apiMessage(invalid) }, { status: 400 });
    }
    const live = isLive(botConfig);
    if (live && botConfig.enabled && (discordChanged || !existing.enabled) && (await liveElsewhere(botConfig))) {
      return NextResponse.json({ error: await apiMessage('discordLiveTwice') }, { status: 400 });
    }
    if (live && discordChanged) await openIntents(new DiscordBot(botConfig));
    const isLine = existing.platform === 'line';
    if (isLine && config.accessToken) {
      const invalid = await prepareLine(botConfig, tokenChanged);
      if (invalid) return NextResponse.json({ error: await apiMessage(invalid) }, { status: 400 });
    }

    if (existing.platform === 'qq') {
      const changed = existing.config.appId !== config.appId || existing.config.appSecret !== config.appSecret;
      const invalid = await prepareQQ(botConfig, changed);
      if (invalid) return NextResponse.json({ error: await apiMessage(invalid) }, { status: 400 });
    }

    // 上面要等平台，期间可能刚打开或关掉长连接
    if (existing.platform === 'discord') config.receive = (await storage.getBot(botId))?.config.receive;

    if (!(await storage.updateBot(botConfig))) {
      return NextResponse.json({ error: 'Bot not found' }, { status: 404 });
    }

    if (isLine && tokenChanged && config.accessToken) await connectLine(botConfig);
    let connection = null;
    if (discordChanged && botConfig.enabled) connection = await connectDiscord(botConfig);
    if (isTelegram) {
      if (existing.enabled && (tokenChanged || !botConfig.enabled)) await disconnectTelegram(existing);
      const changed = tokenChanged || !existing.enabled || existing.config.secret !== botConfig.config.secret;
      if (changed && botConfig.enabled && botConfig.config.accessToken) connection = await connectTelegram(botConfig);
    }

    if (existing.platform === 'qq') await syncQQSockets();
    if (existing.platform === 'discord') await syncDiscordSockets();
    if (existing.platform === 'wechat_claw') await syncClawPolls();

    await writeAuditLog({
      actorUserId: session!.user.id,
      action: 'bot.update',
      entityType: 'bot',
      entityId: botId,
      payload: { platform, name: botConfig.name, enabled: botConfig.enabled, ...(claimed ? { claimed } : {}) },
      request,
    });
    trackOneTrackServerEvent({
      event: 'bot_lifecycle',
      userId: session!.user.id,
      properties: {
        platform_adapter: existing.platform,
        action: 'update',
        enabled: Boolean(botConfig.enabled),
      },
    });

    return NextResponse.json({ success: true, bot: toPublicBot(botConfig), connection });
  } catch (error) {
    console.error('Failed to update bot:', error);
    return NextResponse.json(
      { error: 'Failed to update bot' },
      { status: 500 }
    );
  }
}

/**
 * 删除机器人
 */
export async function DELETE(request: NextRequest, { params }: RouteParams) {
  try {
    const { error, session } = await apiRequireWrite('bots', 'delete');
    if (error) return error;

    const { bot_id: botId } = await params;

    const existing = await storage.getBot(botId);
    if (!existing) {
      return NextResponse.json({ error: 'Bot not found' }, { status: 404 });
    }

    // 只允许所有者访问；没有归属的旧数据只给管理员
    if (!userCanAccessBot(session!, existing)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    await removeBot(existing);

    await writeAuditLog({
      actorUserId: session!.user.id,
      action: 'bot.delete',
      entityType: 'bot',
      entityId: botId,
      payload: { platform: existing.platform, name: existing.name },
      request,
    });
    trackOneTrackServerEvent({
      event: 'bot_lifecycle',
      userId: session!.user.id,
      properties: {
        platform_adapter: existing.platform,
        action: 'delete',
        enabled: false,
      },
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Failed to delete bot:', error);
    return NextResponse.json(
      { error: 'Failed to delete bot' },
      { status: 500 }
    );
  }
}
