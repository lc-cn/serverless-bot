import { NextRequest, NextResponse } from 'next/server';
import { apiRequireWrite } from '@/lib/auth/permissions';
import { createBot } from '@/lib/bots/create-bot';
import { canScanQQ, checkQQScan, startQQScan } from '@/lib/bots/qq-scan';
import { syncQQSockets } from '@/lib/bots/qq-socket';
import { isWebhookSeen } from '@/lib/bots/webhook-seen';
import { apiMessage } from '@/lib/i18n/api-message';
import { storage } from '@/lib/persistence';
import { getBotsByPlatform } from '@/lib/persistence/data';
import { allowBotAction } from '@/lib/security/rate-limit';

const tooMany = async () => NextResponse.json({ error: await apiMessage('tooManyRequests') }, { status: 429 });

/** 开始一次扫码 */
export async function POST() {
  const { error, session } = await apiRequireWrite('bots', 'create');
  if (error) return error;
  if (!canScanQQ()) return NextResponse.json({ error: 'Not available' }, { status: 404 });
  const { id: userId } = session!.user;
  if (!(await allowBotAction(userId))) return tooMany();
  const id = startQQScan(userId);
  return id ? NextResponse.json({ id }) : tooMany();
}

/** 问一次扫好了没有；扫好了就接入，凭据不返回给浏览器 */
export async function PUT(request: NextRequest) {
  const { error, session } = await apiRequireWrite('bots', 'create');
  if (error) return error;
  const user = session!.user;
  const result = checkQQScan(request.nextUrl.searchParams.get('id') ?? '', user.id);
  if (result.state !== 'scanned') return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });

  const { appId, appSecret } = result.credentials;
  const config = { appId, appSecret };
  // 同一个机器人再扫一次是换密钥，不添加第二个
  const existing = (await getBotsByPlatform('qq', user.id)).find((b) => b.config.appId === appId);
  if (existing) {
    const receive = existing.config.receive ?? ((await isWebhookSeen(existing.id)) ? undefined : 'socket');
    await storage.updateBot({ ...existing, configUnreadable: undefined, config: { ...existing.config, ...config, ...(receive ? { receive } : {}) }, updatedAt: Date.now() });
    await syncQQSockets();
    return NextResponse.json({ state: 'done', botId: existing.id });
  }
  const created = await createBot(user, { platform: 'qq', config });
  return created instanceof NextResponse ? created : NextResponse.json({ state: 'done', botId: created.bot.id });
}
