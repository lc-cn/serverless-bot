import { NextRequest, NextResponse } from 'next/server';
import { apiRequireWrite } from '@/lib/auth/permissions';
import { createBot } from '@/lib/bots/create-bot';
import { canScanQQ, checkQQScan, finishQQScan, startQQScan } from '@/lib/bots/qq-scan';
import { apiMessage } from '@/lib/i18n/api-message';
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
  const id = request.nextUrl.searchParams.get('id') ?? '';
  const result = checkQQScan(id, user.id);
  if (result.state !== 'scanned') return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });

  const { appId, appSecret } = result.credentials;
  const created = await createBot(user, { platform: 'qq', config: { appId, appSecret } }).catch((e) => {
    finishQQScan(id, null);
    throw e;
  });
  if (created instanceof NextResponse) {
    finishQQScan(id, null);
    return created;
  }
  finishQQScan(id, created.bot.id);
  return NextResponse.json({ state: 'done', botId: created.bot.id });
}
