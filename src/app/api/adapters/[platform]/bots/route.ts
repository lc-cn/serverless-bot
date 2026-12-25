import { randomBytes } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { deleteBot, getBotsByPlatform, saveBot } from '@/lib/persistence';
import { adapterRegistry } from '@/core';
import { DEFAULT_BOT_SETTINGS, saveBotSettings } from '@/lib/bots/bot-settings';
import { missingBotFields, toPublicBot } from '@/lib/bots/bot-secrets';
import { connectTelegram } from '@/lib/bots/telegram-connect';
import { connectDiscord, prepareDiscord } from '@/lib/bots/discord-connect';
import { connectLine, prepareLine } from '@/lib/bots/line-connect';
import { prepareTelegram } from '@/lib/bots/prepare-telegram';
import { apiMessage } from '@/lib/i18n/api-message';
import { generateId } from '@/lib/shared/utils';
import { createWithinLimit } from '@/lib/security/resource-limits';
import { apiRequireAuth, apiRequireWrite } from '@/lib/auth/permissions';

interface RouteParams {
  params: Promise<{ platform: string }>;
}

/**
 * 获取平台下当前用户的机器人
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { error, session } = await apiRequireAuth();
    if (error) return error;

    const { platform } = await params;
    // 只返回当前用户创建的机器人
    const bots = await getBotsByPlatform(platform, session!.user.id);
    return NextResponse.json({ bots: bots.map(toPublicBot) });
  } catch (error) {
    console.error('Failed to get bots:', error);
    return NextResponse.json(
      { error: 'Failed to get bots' },
      { status: 500 }
    );
  }
}

/**
 * 创建新机器人
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const { error, session } = await apiRequireWrite('bots', 'create');
    if (error) return error;

    const { platform } = await params;
    const body = await request.json();

    const adapter = adapterRegistry.get(platform);
    if (!adapter) {
      return NextResponse.json({ error: 'Platform not supported' }, { status: 404 });
    }

    const now = Date.now();
    const botConfig = {
      id: generateId(),
      platform,
      name: String(body.name ?? '').trim(),
      enabled: body.enabled ?? true,
      config: { ...body.config } as Record<string, unknown>,
      ownerId: session!.user.id, // 记录创建者
      createdAt: now,
      updatedAt: now,
    };

    if (platform === 'telegram') {
      const invalid = await prepareTelegram(botConfig);
      if (invalid) return NextResponse.json({ error: await apiMessage(invalid) }, { status: 400 });
    }
    if (platform === 'discord') {
      const invalid = await prepareDiscord(botConfig);
      if (invalid) return NextResponse.json({ error: await apiMessage(invalid) }, { status: 400 });
    }
    if (platform === 'line') {
      const invalid = await prepareLine(botConfig);
      if (invalid) return NextResponse.json({ error: await apiMessage(invalid) }, { status: 400 });
    }
    // 公众平台要求两边填同一个 Token，没填就生成一个，在机器人页面给主人复制过去
    if (platform === 'wechat_mp' && !String(botConfig.config.token ?? '').trim()) {
      botConfig.config.token = randomBytes(16).toString('hex');
    }
    botConfig.name ||= adapter.getInfo().name;
    const missing = missingBotFields(botConfig);
    if (missing.length > 0) {
      const error = await apiMessage('botFieldsMissing', { fields: missing.join('、') });
      return NextResponse.json({ error }, { status: 400 });
    }

    const limited = await createWithinLimit({
      user: session!.user,
      resource: 'bots',
      save: () => saveBot(botConfig),
      undo: () => deleteBot(botConfig.id),
    });
    if (limited) return limited;

    // 先填好出错时的回复；群里默认不插话。没存上时按空的默认值运行，不影响接入
    await saveBotSettings(botConfig.id, {
      ...DEFAULT_BOT_SETTINGS,
      failureReply: await apiMessage('autoReply.defaultFailure'),
      groupMentionOnly: true,
    }).catch((e) => console.warn('[bots] default settings not saved', e));

    if (platform === 'line') await connectLine(botConfig);
    const connection =
      !botConfig.enabled ? null
      : platform === 'telegram' ? await connectTelegram(botConfig)
      : platform === 'discord' ? await connectDiscord(botConfig)
      : null;

    return NextResponse.json({ success: true, bot: toPublicBot(botConfig), connection });
  } catch (error) {
    console.error('Failed to create bot:', error);
    return NextResponse.json(
      { error: 'Failed to create bot' },
      { status: 500 }
    );
  }
}
