import { NextRequest, NextResponse } from 'next/server';
import { getBotsByPlatform } from '@/lib/persistence';
import { toPublicBot } from '@/lib/bots/bot-secrets';
import { writeAuditLog } from '@/lib/audit';
import { createBot } from '@/lib/bots/create-bot';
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

    const created = await createBot(session!.user, { platform, name: body.name, enabled: body.enabled, config: body.config });
    if (created instanceof NextResponse) return created;
    if (created.existed) await writeAuditLog({ actorUserId: session!.user.id, action: 'bot.update', entityType: 'bot', entityId: created.bot.id, payload: { source: 'added-again', platform }, request });
    return NextResponse.json({ success: true, existed: created.existed, bot: toPublicBot(created.bot), connection: created.connection });
  } catch (error) {
    console.error('Failed to create bot:', error);
    return NextResponse.json(
      { error: 'Failed to create bot' },
      { status: 500 }
    );
  }
}
