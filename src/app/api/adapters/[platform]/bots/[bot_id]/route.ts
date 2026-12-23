import { NextRequest, NextResponse } from 'next/server';
import { storage } from '@/lib/persistence';
import { apiRequireAuth, userCanAccessBot } from '@/lib/auth/permissions';
import { mergeBotConfig, toPublicBot } from '@/lib/bots/bot-secrets';
import { writeAuditLog } from '@/lib/audit';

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
    const { error, session } = await apiRequireAuth();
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

    if (!(await storage.updateBot(botConfig))) {
      return NextResponse.json({ error: 'Bot not found' }, { status: 404 });
    }

    await writeAuditLog({
      actorUserId: session!.user.id,
      action: 'bot.update',
      entityType: 'bot',
      entityId: botId,
      payload: { platform, name: botConfig.name, enabled: botConfig.enabled, ...(claimed ? { claimed } : {}) },
      request,
    });

    return NextResponse.json({ success: true, bot: toPublicBot(botConfig) });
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
    const { error, session } = await apiRequireAuth();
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

    await storage.deleteBot(botId);

    await writeAuditLog({
      actorUserId: session!.user.id,
      action: 'bot.delete',
      entityType: 'bot',
      entityId: botId,
      payload: { platform: existing.platform, name: existing.name },
      request,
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
