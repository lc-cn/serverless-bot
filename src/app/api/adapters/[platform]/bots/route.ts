import { NextRequest, NextResponse } from 'next/server';
import { deleteBot, getBotsByPlatform, saveBot } from '@/lib/persistence';
import { adapterRegistry } from '@/core';
import { missingBotFields, toPublicBot } from '@/lib/bots/bot-secrets';
import { connectTelegram } from '@/lib/bots/telegram-connect';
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

    if (!adapterRegistry.get(platform)) {
      return NextResponse.json({ error: 'Platform not supported' }, { status: 404 });
    }

    const now = Date.now();
    const botConfig = {
      id: generateId(),
      platform,
      name: body.name || 'Unnamed Bot',
      enabled: body.enabled ?? true,
      config: body.config || {},
      ownerId: session!.user.id, // 记录创建者
      createdAt: now,
      updatedAt: now,
    };

    if (platform === 'telegram') {
      const invalid = await prepareTelegram(botConfig);
      if (invalid) return NextResponse.json({ error: await apiMessage(invalid) }, { status: 400 });
    }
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

    const connection =
      platform === 'telegram' && botConfig.enabled ? await connectTelegram(botConfig) : null;

    return NextResponse.json({ success: true, bot: toPublicBot(botConfig), connection });
  } catch (error) {
    console.error('Failed to create bot:', error);
    return NextResponse.json(
      { error: 'Failed to create bot' },
      { status: 500 }
    );
  }
}
